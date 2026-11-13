using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using OpenDentBusiness;
using UnitTestsCore;

namespace UnitTests {
	///<summary>Portable persisted values and legacy fee files across en-US, it-IT and pt-AO. Requires the dedicated test database.</summary>
	[TestClass]
	public class CultureWriteTests:TestBase {
		private static readonly string[] _arrayCultureNames={ "en-US","it-IT","pt-AO" };

		///<summary>Always restores the thread culture, including when an assertion or a database operation fails.</summary>
		private static void RunWithCulture(string cultureName,Action action) {
			CultureInfo cultureOriginal=Thread.CurrentThread.CurrentCulture;
			try {
				Thread.CurrentThread.CurrentCulture=CultureInfo.GetCultureInfo(cultureName);
				action();
			}
			finally {
				Thread.CurrentThread.CurrentCulture=cultureOriginal;
			}
		}

		[DataTestMethod]
		[DataRow("en-US")]
		[DataRow("it-IT")]
		[DataRow("pt-AO")]
		public void CultureWriteTests_FeeImport_LegacyAndInvariantFormats(string cultureName) {
			string fileName=Path.GetTempFileName();
			try {
				ProcedureCode procedureCode=ProcedureCodeT.CreateProcCode("C18import");
				long feeSchedNum=FeeSchedT.CreateFeeSched(FeeScheduleType.Normal,Guid.NewGuid().ToString("N"));
				//Use the actual pt-AO group separator of the .NET Framework runtime, not the PowerShell runtime.
				string groupSeparator=CultureInfo.GetCultureInfo("pt-AO").NumberFormat.NumberGroupSeparator;
				string[] arrayAmounts={ "1234.50","1,234.50","1.234,50","1 234,50","1\u00a0234,50","1\u202f234,50","1"+groupSeparator+"234,50" };
				RunWithCulture(cultureName,() => {
					for(int i=0;i<arrayAmounts.Length;i++) {
						Assert.AreEqual(1234.5,FeeScheds.ParseAmount(arrayAmounts[i]),0.000001,arrayAmounts[i]+" in "+cultureName);
						//Exercise both insertion and update in the real importer, not just the parser.
						if(i>0) {
							FeeT.UpdateFee(feeSchedNum,procedureCode.CodeNum,9);
						}
						File.WriteAllText(fileName,procedureCode.ProcCode+"\t"+arrayAmounts[i]+"\t\r\n");
						OpenDental.FeeL.ImportFees(fileName,feeSchedNum,0,0);
						Fee fee=Fees.GetListExact(feeSchedNum,0,0).Single(x => x.CodeNum==procedureCode.CodeNum);
						Assert.AreEqual(1234.5,fee.Amount,0.000001,arrayAmounts[i]+" imported in "+cultureName);
					}
				});
			}
			finally {
				File.Delete(fileName);
			}
		}

		[DataTestMethod]
		[DataRow("en-US")]
		[DataRow("it-IT")]
		[DataRow("pt-AO")]
		public void CultureWriteTests_FeeExportImport_DifferentCultures(string writerCulture) {
			string fileName=Path.GetTempFileName();
			try {
				ProcedureCode procedureCode=ProcedureCodeT.CreateProcCode("C18export");
				long feeSchedSource=FeeSchedT.CreateFeeSched(FeeScheduleType.Normal,Guid.NewGuid().ToString("N"));
				FeeT.CreateFee(feeSchedSource,procedureCode.CodeNum,1234.5);
				RunWithCulture(writerCulture,() => FeeScheds.ExportFeeSchedule(feeSchedSource,0,0,fileName));
				string amountText=File.ReadLines(fileName).Single(x => x.StartsWith(procedureCode.ProcCode+"\t",StringComparison.Ordinal)).Split('\t')[1];
				Assert.AreEqual("1234.50",amountText);
				foreach(string readerCulture in _arrayCultureNames) {
					long feeSchedTarget=FeeSchedT.CreateFeeSched(FeeScheduleType.Normal,Guid.NewGuid().ToString("N"));
					RunWithCulture(readerCulture,() => {
						OpenDental.FeeL.ImportFees(fileName,feeSchedTarget,0,0);
						Fee fee=Fees.GetListExact(feeSchedTarget,0,0).Single(x => x.CodeNum==procedureCode.CodeNum);
						Assert.AreEqual(1234.5,fee.Amount,0.000001,writerCulture+" -> "+readerCulture);
					});
				}
			}
			finally {
				File.Delete(fileName);
			}
		}

		[TestMethod]
		public void CultureWriteTests_SecurityLockDate_IsoAcrossCultures() {
			string valueOriginal=PrefC.GetString(PrefName.SecurityLockDate);
			try {
				DateTime dateExpected=new DateTime(2026,4,5);
				foreach(string writerCulture in _arrayCultureNames) {
					RunWithCulture(writerCulture,() => {
						//Same write contract as CentralSyncHelper.PushSecurity and FormSecurityLock; no Central Manager UI required.
						Prefs.UpdateString(PrefName.SecurityLockDate,POut.Date(dateExpected,false));
					});
					Assert.AreEqual("2026-04-05",PrefC.GetString(PrefName.SecurityLockDate));
					foreach(string readerCulture in _arrayCultureNames) {
						RunWithCulture(readerCulture,() => {
							Assert.AreEqual(dateExpected,PrefC.GetDate(PrefName.SecurityLockDate));
							Assert.AreEqual(dateExpected,PIn.Date(PrefC.GetString(PrefName.SecurityLockDate)));
						});
					}
				}
			}
			finally {
				Prefs.UpdateString(PrefName.SecurityLockDate,valueOriginal);
			}
		}

		[TestMethod]
		public void CultureWriteTests_SalesTaxPercentage_InvariantWriteAcrossCultures() {
			string valueOriginal=PrefC.GetString(PrefName.SalesTaxPercentage);
			try {
				foreach(string writerCulture in _arrayCultureNames) {
					RunWithCulture(writerCulture,() => {
						Prefs.UpdateString(PrefName.SalesTaxPercentage,"0");
						Assert.IsTrue(Prefs.UpdateDouble(PrefName.SalesTaxPercentage,4.7125,doRounding:false,doUseEnUSFormat:true));
					});
					//UpdateDouble caches newValue.ToString(), but its SQL uses POut.Double with the supplied flags.
					Assert.AreEqual("4.7125",DataCore.GetScalar("SELECT ValueString FROM preference WHERE PrefName='SalesTaxPercentage'"));
					foreach(string readerCulture in _arrayCultureNames) {
						RunWithCulture(readerCulture,() => {
							Assert.AreEqual(4.7125,PrefC.GetDouble(PrefName.SalesTaxPercentage),0.0000001);//Localized cache.
							Prefs.RefreshCache();
							Assert.AreEqual(4.7125,PrefC.GetDouble(PrefName.SalesTaxPercentage),0.0000001);//Invariant database.
							Assert.AreEqual(4.7125,PrefC.GetDouble(PrefName.SalesTaxPercentage,true),0.0000001);
						});
					}
				}
			}
			finally {
				Prefs.UpdateString(PrefName.SalesTaxPercentage,valueOriginal);
			}
		}

		[DataTestMethod]
		[DataRow("en-US")]
		[DataRow("it-IT")]
		[DataRow("pt-AO")]
		public void CultureWriteTests_SalesTaxPercentage_LegacyValues(string writerCulture) {
			string valueOriginal=PrefC.GetString(PrefName.SalesTaxPercentage);
			try {
				double[] arrayPercentages={ 8.5,4.712,0.0000001 };
				foreach(double percentage in arrayPercentages) {
					RunWithCulture(writerCulture,() => Prefs.UpdateString(PrefName.SalesTaxPercentage,POut.Double(percentage,doRounding:false)));
					foreach(string readerCulture in _arrayCultureNames) {
						RunWithCulture(readerCulture,() => {
							Assert.AreEqual(percentage,PrefC.GetDouble(PrefName.SalesTaxPercentage),0.000000001,writerCulture+" -> "+readerCulture);
							Assert.AreEqual(percentage,PrefC.GetDouble(PrefName.SalesTaxPercentage,true),0.000000001);
							Assert.AreEqual(percentage,PrefC.GetDouble(PrefName.SalesTaxPercentage,false),0.000000001);
							//The comparison used by UpdateDouble must also understand the old value and avoid a false change.
							Assert.IsFalse(Prefs.UpdateDouble(PrefName.SalesTaxPercentage,percentage,doRounding:false,doUseEnUSFormat:true));
						});
					}
				}
			}
			finally {
				Prefs.UpdateString(PrefName.SalesTaxPercentage,valueOriginal);
			}
		}

		[DataTestMethod]
		[DataRow("en-US",1234.0)]
		[DataRow("it-IT",1.234)]
		[DataRow("pt-AO",1.234)]
		public void CultureWriteTests_FeeParse_AmbiguousLegacyUsesCurrentCulture(string cultureName,double expected) {
			RunWithCulture(cultureName,() => {
				Assert.AreEqual(expected,FeeScheds.ParseAmount("1,234"),0.0000001);
				Assert.AreEqual(1.234,FeeScheds.ParseAmount("1.234"),0.0000001);//Plain dot-decimal always wins.
				Assert.AreEqual(-1234.5,FeeScheds.ParseAmount("-1234.50"),0.0000001);
			});
		}

		[TestMethod]
		public void CultureWriteTests_FeeParse_InvalidInputKeepsZeroFallback() {
			foreach(string cultureName in _arrayCultureNames) {
				RunWithCulture(cultureName,() => {
					Assert.AreEqual(0.0,FeeScheds.ParseAmount("not an amount"));
					Assert.AreEqual(0.0,FeeScheds.ParseAmount("12,34.50"));
					Assert.AreEqual(0.0,FeeScheds.ParseAmount(null));
				});
			}
		}
	}
}
