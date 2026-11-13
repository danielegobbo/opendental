using System;
using System.IO;
using System.Linq;
using CodeBase;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json;
using OpenDentBusiness;

namespace UnitTests {
	[TestClass]
	[DoNotParallelize]
	public class CrashReportLocalTests:TestBase {
		private static Exception CreateException() {
			try {
				throw new InvalidOperationException("PatNum=987654; patient Jane Secret; SELECT * FROM patient",new Exception("Jane Secret"));
			}
			catch(Exception ex) {
				ex.Data["Patient"]="Jane Secret";
				return ex;
			}
		}

		private static void WithDirectory(Action<string> action) {
			string directory=Path.Combine(Path.GetTempPath(),"CrashReportLocalTests-"+Guid.NewGuid().ToString("N"));
			Directory.CreateDirectory(directory);
			try { action(directory); }
			finally { Directory.Delete(directory,true); }
		}

		[TestMethod]
		public void CrashReportLocal_BuildReport_ExcludesPatientData() {
			LocalCrashReport report=CrashReportLocal.BuildReport(CreateException(),"test-thread","Chart");
			string text=CrashReportLocal.BuildLogText(report);
			StringAssert.Contains(text,Environment.MachineName);
			StringAssert.Contains(text,Environment.UserName);
			StringAssert.Contains(text,"Open Dental user:");
			StringAssert.Contains(text,"Time:");
			StringAssert.Contains(text,report.Version);
			StringAssert.Contains(text,"Chart");
			StringAssert.Contains(text,"test-thread");
			StringAssert.Contains(text,"System.InvalidOperationException");
			StringAssert.Contains(text,nameof(CreateException));
			Assert.IsFalse((JsonConvert.SerializeObject(report)).Contains("PatNum"),"PatNum");
			Assert.IsFalse((text).Contains("987654"),"987654");
			Assert.IsFalse((text).Contains("Jane Secret"),"Jane Secret");
			Assert.IsFalse((text).Contains("SELECT"),"SELECT");
		}

		[TestMethod]
		public void CrashReportLocal_BuildAlert_AllClinicsGeneric() {
			LocalCrashReport report=CrashReportLocal.BuildReport(CreateException());
			report.LogPath=@"C:\LocalLogs\crash.log";
			AlertItem alert=CrashReportLocal.BuildAlert(report);
			Assert.AreEqual(AlertType.Generic,alert.Type);
			Assert.AreEqual(-1L,alert.ClinicNum);
			Assert.AreEqual(0L,alert.UserNum);//Subscriptions, not a guessed director account.
			Assert.AreEqual(SeverityType.High,alert.Severity);
			Assert.IsTrue(alert.Actions.HasFlag(ActionType.ShowItemValue));
			StringAssert.Contains(alert.Description,report.Computer);
			StringAssert.Contains(alert.Description,report.Summary);
			StringAssert.Contains(alert.ItemValue,report.LogPath);
			Assert.IsFalse((alert.Description+alert.ItemValue).Contains("Jane Secret"),"Jane Secret");
			Assert.IsFalse((alert.Description+alert.ItemValue).Contains("PatNum"),"PatNum");
		}

		[TestMethod]
		public void CrashReportLocal_Pending_FailureThenRecovery() {
			WithDirectory(directory => {
				LocalCrashReport report=CrashReportLocal.BuildReport(CreateException());
				report.DatabaseKey="database-A";
				CrashReportLocal.SavePending(report,directory);
				string pending=Path.Combine(directory,report.Id+".pending");
				Assert.IsTrue(File.Exists(report.LogPath));//Direct writer also works with ODBuild.IsUnitTest.
				Assert.AreEqual(0,CrashReportLocal.ReplayPending(directory,"database-A",alert => { throw new IOException("DB offline"); }));
				Assert.IsTrue(File.Exists(pending));
				int published=0;
				Assert.AreEqual(1,CrashReportLocal.ReplayPending(directory,"database-A",alert => {
					published++;
					StringAssert.Contains(alert.ItemValue,report.LogPath);
				}));
				Assert.AreEqual(1,published);
				Assert.IsFalse(File.Exists(pending));
				Assert.IsTrue(File.Exists(Path.ChangeExtension(pending,"reported")));
				Assert.AreEqual(0,CrashReportLocal.ReplayPending(directory,"database-A",alert => published++));
				Assert.AreEqual(1,published);
			});
		}

		[TestMethod]
		public void CrashReportLocal_Pending_DatabaseIsolationAndFirstLoginBinding() {
			WithDirectory(directory => {
				LocalCrashReport report=CrashReportLocal.BuildReport(CreateException());
				report.DatabaseKey="";//Crash before selecting a DB.
				CrashReportLocal.SavePending(report,directory);
				Assert.AreEqual(0,CrashReportLocal.ReplayPending(directory,"database-A",alert => { throw new IOException("DB offline"); }));
				int published=0;
				Assert.AreEqual(0,CrashReportLocal.ReplayPending(directory,"database-B",alert => published++));
				Assert.AreEqual(0,published);
				Assert.AreEqual(1,CrashReportLocal.ReplayPending(directory,"database-A",alert => published++));
				Assert.AreEqual(1,published);
			});
		}

		[TestMethod]
		public void CrashReportLocal_Pending_RebuildsMissingLogAndSkipsCorruptSignal() {
			WithDirectory(directory => {
				LocalCrashReport report=CrashReportLocal.BuildReport(CreateException());
				report.DatabaseKey="database-A";
				CrashReportLocal.SavePending(report,directory);
				File.Delete(report.LogPath);//Simulate failure after pending was written but before the log was written.
				File.WriteAllText(Path.Combine(directory,"broken.pending"),"invalid JSON");
				Assert.AreEqual(1,CrashReportLocal.ReplayPending(directory,"database-A",alert => Assert.IsTrue(File.Exists(report.LogPath))));
				Assert.IsFalse((File.ReadAllText(report.LogPath)).Contains("Jane Secret"),"Jane Secret");
				Assert.IsTrue(File.Exists(Path.Combine(directory,"broken.pending")));
			});
		}

		[TestMethod]
		public void CrashReportLocal_Pending_CreatesDatabaseAlertAndDeduplicatesRetry() {
			WithDirectory(directory => {
				LocalCrashReport report=CrashReportLocal.BuildReport(CreateException());
				report.DatabaseKey=CrashReportLocal.GetDatabaseKey();
				long alertNum=0;
				try {
					CrashReportLocal.SavePending(report,directory);
					Assert.AreEqual(1,CrashReportLocal.ReplayPending(directory,report.DatabaseKey));
					AlertItem alert=AlertItems.RefreshForType(AlertType.Generic).Single(x => x.ItemValue==CrashReportLocal.BuildAlert(report).ItemValue);
					alertNum=alert.AlertItemNum;
					Assert.AreEqual(-1L,AlertItems.GetOne(alertNum).ClinicNum);
					//Simulate a lost acknowledgement: replay the same pending signal while the DB alert already exists.
					File.Move(Path.Combine(directory,report.Id+".reported"),Path.Combine(directory,report.Id+".pending"));
					Assert.AreEqual(1,CrashReportLocal.ReplayPending(directory,report.DatabaseKey));
					Assert.AreEqual(1,AlertItems.RefreshForType(AlertType.Generic).Count(x => x.ItemValue==alert.ItemValue));
					//A pending copy in the fallback folder has the same report ID and must not create another alert.
					string fallback=Path.Combine(directory,"fallback");
					CrashReportLocal.SavePending(report,fallback);
					Assert.AreEqual(1,CrashReportLocal.ReplayPending(fallback,report.DatabaseKey));
					Assert.AreEqual(1,AlertItems.RefreshForType(AlertType.Generic).Count(x => x.ItemValue!=null && x.ItemValue.EndsWith(report.Id+".log",StringComparison.Ordinal)));
				}
				finally {
					if(alertNum!=0) { AlertItems.Delete(alertNum); }
				}
			});
		}
	}
}
