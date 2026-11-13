using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using Newtonsoft.Json;
using DataConnectionBase;

namespace OpenDentBusiness {
	///<summary>Fork-local crash logging. Never builds a BugSubmission or contacts HQ. Files belong to the Windows account running OD.</summary>
	public static class CrashReportLocal {
		[ThreadStatic]
		private static bool _isReporting;
		private static readonly object _lock=new object();

		///<summary>Free-form exception messages, Data, SQL, file paths and parameter values can contain patient data. Never persist them.</summary>
		public static LocalCrashReport BuildReport(Exception ex,string threadName="",string moduleName="") {
			LocalCrashReport report=new LocalCrashReport();
			report.Id=Guid.NewGuid().ToString("N");
			report.Time=DateTimeOffset.Now;
			report.Computer=Environment.MachineName;
			report.WindowsUser=Environment.UserDomainName+"\\"+Environment.UserName;
			report.OpenDentalUser="(not logged in)";
			try { report.OpenDentalUser=Security.CurUser?.UserName??report.OpenDentalUser; }
			catch(Exception) { }//Security.CurUser can be unavailable during early startup or on a server thread.
			report.Version=typeof(CrashReportLocal).Assembly.GetName().Version.ToString();
			report.Module=string.IsNullOrEmpty(moduleName)?(ex?.TargetSite?.DeclaringType?.FullName??"Unknown"):moduleName;
			report.Thread=string.IsNullOrEmpty(threadName)?(Thread.CurrentThread.Name??"unnamed"):threadName;
			report.DatabaseKey=GetDatabaseKey();
			report.Summary="Application error ("+(ex?.GetType().Name??"Exception")+")";
			StringBuilder text=new StringBuilder();
			AppendException(text,ex,new HashSet<Exception>(),0);
			report.ExceptionText=text.ToString();
			return report;
		}

		private static void AppendException(StringBuilder text,Exception ex,HashSet<Exception> setSeen,int depth) {
			if(ex==null || depth>=10 || !setSeen.Add(ex)) {
				return;
			}
			text.AppendLine(ex.GetType().FullName+" (0x"+ex.HResult.ToString("X8",CultureInfo.InvariantCulture)+"): [free-form message omitted to exclude patient data]");
			//Reflect stack frames instead of copying Exception.ToString(), which includes arbitrary messages and SQL.
			StackFrame[] arrayFrames=new StackTrace(ex,false).GetFrames()??new StackFrame[0];
			foreach(StackFrame frame in arrayFrames) {
				System.Reflection.MethodBase method=frame.GetMethod();
				text.AppendLine("  at "+method?.DeclaringType?.FullName+"."+method?.Name);
			}
			if(arrayFrames.Length==0) {
				text.AppendLine("  [no stack available]");
			}
			if(ex is AggregateException aggregate) {
				foreach(Exception inner in aggregate.InnerExceptions) {
					AppendException(text,inner,setSeen,depth+1);
				}
			}
			else {
				AppendException(text,ex.InnerException,setSeen,depth+1);
			}
		}

		///<summary>Only hashes connection metadata already in memory; never queries a failing database or persists credentials.</summary>
		public static string GetDatabaseKey() {
			string connection=RemotingClient.MiddleTierRole==MiddleTierRole.ClientMT?RemotingClient.ServerURI
				:DataConnection.GetServerName()+"/"+DataConnection.GetDatabaseName();
			if(string.IsNullOrEmpty(connection) || connection=="/") {
				return "";//An error before database selection is assigned to the next successful login on this Windows account.
			}
			using(SHA256 hash=SHA256.Create()) {
				return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(connection))).Replace("-","");
			}
		}

		public static string BuildLogText(LocalCrashReport report) {
			return "Computer: "+report.Computer+"\r\nWindows user: "+report.WindowsUser+"\r\nOpen Dental user: "+report.OpenDentalUser
				+"\r\nTime: "+report.Time.ToString("o",CultureInfo.InvariantCulture)+"\r\nVersion: "+report.Version
				+"\r\nModule: "+report.Module+"\r\nThread: "+report.Thread+"\r\n"+report.ExceptionText;
		}

		///<summary>All clinics, visible through Generic subscriptions. ItemValue contains only the summary and local log path.</summary>
		public static AlertItem BuildAlert(LocalCrashReport report) {
			return new AlertItem {
				Type=AlertType.Generic,
				ClinicNum=-1,
				Severity=SeverityType.High,
				Actions=ActionType.MarkAsRead | ActionType.Delete | ActionType.ShowItemValue,
				Description=report.Computer+" "+report.Time.ToString("yyyy-MM-dd HH:mm:ss zzz",CultureInfo.InvariantCulture)+": "+report.Summary,
				ItemValue=report.LogPath,
			};
		}

		///<summary>Writes the durable pending signal before attempting the log/DB. Does not use Logger, whose unit-test guard skips writes.</summary>
		public static void SavePending(LocalCrashReport report,string directory) {
			Directory.CreateDirectory(directory);
			report.LogPath=Path.Combine(directory,report.Id+".log");
			string pathPending=Path.Combine(directory,report.Id+".pending");
			string pathTemporary=pathPending+".tmp";
			File.WriteAllText(pathTemporary,JsonConvert.SerializeObject(report),Encoding.UTF8);
			File.Move(pathTemporary,pathPending);
			File.WriteAllText(report.LogPath,BuildLogText(report),Encoding.UTF8);
		}

		///<summary>Retries each durable signal independently. Failed DB calls leave it pending. Acknowledges only after successful publication.</summary>
		public static int ReplayPending(string directory,string databaseKey,Action<AlertItem> publish=null) {
			if(publish==null) { publish=Publish; }
			int count=0;
			if(string.IsNullOrEmpty(databaseKey) || !Directory.Exists(directory)) {
				return count;
			}
			//Multiple OD processes on the same PC/account must not replay the same files concurrently.
			using(Mutex mutex=new Mutex(false,"Local\\OpenDentalLocalCrashReports")) {
				bool hasLock=false;
				try {
					try { hasLock=mutex.WaitOne(0); }
					catch(AbandonedMutexException) { hasLock=true; }
					if(!hasLock) {
						return count;
					}
					foreach(string pathPending in Directory.GetFiles(directory,"*.pending")) {
						try {
							LocalCrashReport report=JsonConvert.DeserializeObject<LocalCrashReport>(File.ReadAllText(pathPending));
							if(report==null || report.Id!=Path.GetFileNameWithoutExtension(pathPending)
								|| !Guid.TryParseExact(report.Id,"N",out Guid id)
								|| (!string.IsNullOrEmpty(report.DatabaseKey) && report.DatabaseKey!=databaseKey)) {
								continue;
							}
							//Bind previously unassigned errors before the DB attempt, so later DB switches cannot misroute them.
							if(string.IsNullOrEmpty(report.DatabaseKey)) {
								report.DatabaseKey=databaseKey;
								string pathBinding=pathPending+".binding";
								File.WriteAllText(pathBinding,JsonConvert.SerializeObject(report),Encoding.UTF8);
								File.Replace(pathBinding,pathPending,null);//Keep the old durable signal intact until replacement succeeds.
							}
							report.LogPath=Path.Combine(directory,report.Id+".log");
							if(!File.Exists(report.LogPath)) {
								File.WriteAllText(report.LogPath,BuildLogText(report),Encoding.UTF8);
							}
							publish(BuildAlert(report));
							File.Move(pathPending,Path.ChangeExtension(pathPending,"reported"));
							count++;
						}
						catch(Exception) {
							//Do not recurse into the crash handler. The pending file is retried on the next successful startup.
						}
					}
				}
				finally {
					if(hasLock) { mutex.ReleaseMutex(); }
				}
			}
			return count;
		}

		private static void Publish(AlertItem alertItem) {
			//Also covers a lost DB acknowledgement or a crash between Insert and renaming the pending file.
			string fileName=Path.GetFileName(alertItem.ItemValue);
			if(!AlertItems.RefreshForType(AlertType.Generic).Any(x => x.ItemValue!=null && x.ItemValue.EndsWith(fileName,StringComparison.Ordinal))) {
				AlertItems.Insert(alertItem);//Existing Middle Tier guards remain in force.
			}
		}

		private static IEnumerable<string> GetDirectories() {
			yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"OpenDental","CrashReports");
			yield return Path.Combine(Path.GetTempPath(),"OpenDental","CrashReports");
		}

		///<summary>Must be called after successful DB connection/authentication. Never prevents startup if disk/DB is unavailable.</summary>
		public static void FlushPending() {
			if(!Security.IsUserLoggedIn) { return; }
			lock(_lock) {
				foreach(string directory in GetDirectories()) {
					try { ReplayPending(directory,GetDatabaseKey(),Publish); }
					catch(Exception) { }
				}
			}
		}

		///<summary>Returns a truthful UI message even if storage fails. The legacy submission preference is deliberately ignored.</summary>
		public static bool Report(Exception ex,out string displayMessage,string threadName="",string moduleName="") {
			displayMessage="Application error. The local report could not be saved. Contact the practice director.";
			if(_isReporting) { return false; }
			_isReporting=true;
			try {
				lock(_lock) {
					LocalCrashReport report=BuildReport(ex,threadName,moduleName);
					foreach(string directory in GetDirectories()) {
						try {
							SavePending(report,directory);
							displayMessage="Application error. Local log: "+report.LogPath+"\r\nAn internal alert is saved or pending the next successful startup.";
							if(Security.IsUserLoggedIn) {
								try { ReplayPending(directory,report.DatabaseKey,Publish); }
								catch(Exception) { }
							}
							return true;
						}
						catch(Exception) { }//Try the writable temporary directory if LocalAppData is unavailable.
					}
				}
			}
			catch(Exception) { }//Logging must not replace the original failure.
			finally { _isReporting=false; }
			return false;
		}
	}

	///<summary>Only explicit diagnostic metadata. No patient object, exception object, SQL or arbitrary exception messages.</summary>
	public class LocalCrashReport {
		public string Id;
		public DateTimeOffset Time;
		public string Computer;
		public string WindowsUser;
		public string OpenDentalUser;
		public string Version;
		public string Module;
		public string Thread;
		public string DatabaseKey;
		public string Summary;
		public string ExceptionText;
		public string LogPath;
	}
}
