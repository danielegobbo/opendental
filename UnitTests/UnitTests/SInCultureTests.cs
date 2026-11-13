using System;
using System.Globalization;
using System.Threading;
using DataConnectionBase;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace UnitTests {
	///<summary>Documents how SIn.Date, SIn.DateT and SIn.Decimal depend on the current culture (task C16, pt-AO localization).
	///No method is corrected here: these tests are the evidence used to decide the C18 fix.
	///A test whose name ends in _BugAttuale encodes the correct behaviour and is expected to fail today;
	///its comment names the concrete code path that reaches the defect.</summary>
	[TestClass]
	public class SInCultureTests:TestBase {

		private static readonly CultureInfo _cultureEnUs=CultureInfo.GetCultureInfo("en-US");
		private static readonly CultureInfo _cultureItIt=CultureInfo.GetCultureInfo("it-IT");
		private static readonly CultureInfo _culturePtAo=CultureInfo.GetCultureInfo("pt-AO");
		private CultureInfo _cultureOriginal;

		///<summary>This method will execute just before each test in this class.</summary>
		[TestInitialize]
		public void SetupTest() {
			_cultureOriginal=Thread.CurrentThread.CurrentCulture;
		}

		///<summary>This method will execute after each test in this class.</summary>
		[TestCleanup]
		public void TearDownTest() {
			Thread.CurrentThread.CurrentCulture=_cultureOriginal;
		}

		///<summary>Sets the culture for the duration of the action and always restores the previous one.</summary>
		private static void RunWithCulture(CultureInfo culture,Action action) {
			CultureInfo cultureOld=Thread.CurrentThread.CurrentCulture;
			try {
				Thread.CurrentThread.CurrentCulture=culture;
				action();
			}
			finally {
				Thread.CurrentThread.CurrentCulture=cultureOld;
			}
		}

		///<summary>Database path, same culture on both sides. See AdjustmentCrud.cs:52:
		///adjustment.AdjDate=PIn.Date(row["AdjDate"].ToString()). The DataTable column is a DateTime, ToString() formats it
		///with the current culture and SIn.Date parses it back with the same culture, so the round trip has to be exact.</summary>
		[TestMethod]
		public void SInCultureTests_DbRoundTrip_EnUs() {
			DateTime dateTimeDb=new DateTime(2026,11,13,14,30,0);//Day 13 and month 11 expose any day/month swap.
			DateTime dateOnlyDb=new DateTime(2026,1,5);//Both numbers below 13: only the order can be wrong.
			RunWithCulture(_cultureEnUs,() => {
				Assert.AreEqual(dateTimeDb,SIn.Date(dateTimeDb.ToString()));
				Assert.AreEqual(dateTimeDb,SIn.DateT(dateTimeDb.ToString()));
				Assert.AreEqual(dateOnlyDb,SIn.Date(dateOnlyDb.ToString()));
				Assert.AreEqual("11/13/2026",dateTimeDb.ToString("d"));//Documents the en-US format.
			});
		}

		///<summary>Same database round trip with it-IT: day first, no AM/PM.</summary>
		[TestMethod]
		public void SInCultureTests_DbRoundTrip_ItIt() {
			DateTime dateTimeDb=new DateTime(2026,11,13,14,30,0);
			DateTime dateOnlyDb=new DateTime(2026,1,5);
			RunWithCulture(_cultureItIt,() => {
				Assert.AreEqual(dateTimeDb,SIn.Date(dateTimeDb.ToString()));
				Assert.AreEqual(dateTimeDb,SIn.DateT(dateTimeDb.ToString()));
				Assert.AreEqual(dateOnlyDb,SIn.Date(dateOnlyDb.ToString()));
				Assert.AreEqual("13/11/2026",dateTimeDb.ToString("d"));
			});
		}

		///<summary>Same database round trip with pt-AO: same shape as it-IT, which is what the Angola pilot expects.</summary>
		[TestMethod]
		public void SInCultureTests_DbRoundTrip_PtAo() {
			DateTime dateTimeDb=new DateTime(2026,11,13,14,30,0);
			DateTime dateOnlyDb=new DateTime(2026,1,5);
			RunWithCulture(_culturePtAo,() => {
				Assert.AreEqual(dateTimeDb,SIn.Date(dateTimeDb.ToString()));
				Assert.AreEqual(dateTimeDb,SIn.DateT(dateTimeDb.ToString()));
				Assert.AreEqual(dateOnlyDb,SIn.Date(dateOnlyDb.ToString()));
				Assert.AreEqual("13/11/2026",dateTimeDb.ToString("d"));
			});
		}

		///<summary>The other way dates come back as text: MySQL itself returns "yyyy-MM-dd HH:mm:ss" (user queries, reports,
		///DataTable columns read as strings). That format carries no local separators and has to be read in every culture.</summary>
		[TestMethod]
		public void SInCultureTests_MySqlDateFormat_AllCultures() {
			DateTime dateTimeDb=new DateTime(2026,11,13,14,30,0);
			DateTime dateDb=new DateTime(2026,11,13);
			foreach(CultureInfo culture in new[] { _cultureEnUs,_cultureItIt,_culturePtAo }) {
				RunWithCulture(culture,() => {
					Assert.AreEqual(dateTimeDb,SIn.Date("2026-11-13 14:30:00"),culture.Name);
					Assert.AreEqual(dateDb,SIn.Date("2026-11-13"),culture.Name);
					Assert.AreEqual(dateTimeDb,SIn.DateT("2026-11-13 14:30:00"),culture.Name);
				});
			}
		}

		///<summary>Ambiguous day/month text typed by the user: each computer reads it with its own convention.
		///This is correct for user input and is the reason a blanket invariant parse would break data entry in Angola.</summary>
		[TestMethod]
		public void SInCultureTests_UserInput_AmbiguousDayMonth_EnUs() {
			RunWithCulture(_cultureEnUs,() => Assert.AreEqual(new DateTime(2026,5,4),SIn.Date("05/04/2026")));
		}

		///<summary>Same text as above on an it-IT computer: 5 April, not 4 May.</summary>
		[TestMethod]
		public void SInCultureTests_UserInput_AmbiguousDayMonth_ItIt() {
			RunWithCulture(_cultureItIt,() => Assert.AreEqual(new DateTime(2026,4,5),SIn.Date("05/04/2026")));
		}

		///<summary>Same text on a pt-AO computer: 5 April. Input as the patient writes it works today.</summary>
		[TestMethod]
		public void SInCultureTests_UserInput_AmbiguousDayMonth_PtAo() {
			RunWithCulture(_culturePtAo,() => Assert.AreEqual(new DateTime(2026,4,5),SIn.Date("05/04/2026")));
		}

		///<summary>_BugAttuale. A date written on an en-US computer and read on a pt-AO one.
		///Today SIn.Date catches the FormatException and returns DateTime.MinValue (SIn.cs:83-86), so the date disappears silently.
		///Real path: CentralManager/Db/CentralSyncHelper.cs:54 formats SecurityLockDate with ToShortDateString() and line 226 stores
		///that text in the preference table; every workstation reads it back with PrefC.GetDate -> PIn.Date (PrefC.cs:301).
		///Correct behaviour: the value survives. Either the writer stores ISO text (POut.Date/POut.DateT) or the reader parses invariant;
		///if C18 fixes the writer, this test becomes obsolete rather than satisfied.</summary>
		[TestMethod]
		public void SInCultureTests_EnUsTextReadInPtAo_BugAttuale() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureEnUs,() => textDb=dateDb.ToString());
			RunWithCulture(_culturePtAo,() => Assert.AreEqual(dateDb,SIn.Date(textDb)));
		}

		///<summary>_BugAttuale. Same write/read pair as above with an it-IT reader, plus SIn.DateT, which also returns MinValue.</summary>
		[TestMethod]
		public void SInCultureTests_EnUsTextReadInItIt_BugAttuale() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureEnUs,() => textDb=dateDb.ToString());
			RunWithCulture(_cultureItIt,() => {
				Assert.AreEqual(dateDb,SIn.Date(textDb));
				Assert.AreEqual(dateDb,SIn.DateT(textDb));
			});
		}

		///<summary>_BugAttuale. The opposite direction: text written day-first on an it-IT/pt-AO computer
		///("13/11/2026 14:30:00") read on an en-US one. Month 13 cannot be parsed, so a security lock date or an appointment
		///date written by a Portuguese workstation comes back as MinValue on an English one.</summary>
		[TestMethod]
		public void SInCultureTests_ItItTextReadInEnUs_BugAttuale() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureItIt,() => textDb=dateDb.ToString());
			RunWithCulture(_cultureEnUs,() => Assert.AreEqual(dateDb,SIn.Date(textDb)));
		}

		///<summary>Database decimals are text with a dot, independent of the server locale. See RpProdInc.cs:2693:
		///PIn.Decimal(row["Amount"].ToString()). In en-US the dot is the decimal separator, so the value is read correctly.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_DbText_EnUs() {
			RunWithCulture(_cultureEnUs,() => {
				Assert.AreEqual(1.5m,SIn.Decimal("1.5"));
				Assert.AreEqual(1.5m,SIn.Decimal("1.5000"));
				Assert.AreEqual(1500.50m,SIn.Decimal("1500.50"));
			});
		}

		///<summary>_BugAttuale. The same database text read on an it-IT computer: there the dot is the group separator,
		///so SIn.Decimal (System.Convert.ToDecimal, SIn.cs:108) reads "1.5" as 15 and "1500.50" as 150050.
		///Correct behaviour: text that comes from the database is not written in the local format, so the value must not change.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_DbText_ItIt_BugAttuale() {
			RunWithCulture(_cultureItIt,() => {
				Assert.AreEqual(1.5m,SIn.Decimal("1.5"));
				Assert.AreEqual(1500.50m,SIn.Decimal("1500.50"));
			});
		}

		///<summary>_BugAttuale. On pt-AO the group separator is a space, so a dotted database value throws and SIn.Decimal
		///returns 0 (SIn.cs:110-113): every amount read from the database becomes zero, without any error.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_DbText_PtAo_BugAttuale() {
			RunWithCulture(_culturePtAo,() => {
				Assert.AreEqual(1.5m,SIn.Decimal("1.5"));
				Assert.AreEqual(1500.50m,SIn.Decimal("1500.50"));
			});
		}

		///<summary>Local user input with a comma works today in the cultures that use the comma as decimal separator,
		///so the C18 fix must not change the parse of typed values.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_UserInputComma_ItItAndPtAo() {
			foreach(CultureInfo culture in new[] { _cultureItIt,_culturePtAo }) {
				RunWithCulture(culture,() => Assert.AreEqual(1.5m,SIn.Decimal("1,5"),culture.Name));
			}
		}

		///<summary>Documents why one text cannot be both user input and database value: in en-US "1,5" is fifteen
		///because the comma is the group separator, while in it-IT it is one and a half.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_CommaIsGroupSeparator_EnUs() {
			RunWithCulture(_cultureEnUs,() => Assert.AreEqual(15m,SIn.Decimal("1,5")));
		}

		///<summary>Documents the silent contract that turns a culture mismatch into missing data instead of an error:
		///empty text and unparsable text fall back to DateTime.MinValue or 0. "13/13/2026" has no valid month anywhere.</summary>
		[TestMethod]
		public void SInCultureTests_EmptyAndInvalid_ReturnDefaults() {
			foreach(CultureInfo culture in new[] { _cultureEnUs,_cultureItIt,_culturePtAo }) {
				RunWithCulture(culture,() => {
					Assert.AreEqual(DateTime.MinValue,SIn.Date(""),culture.Name);
					Assert.AreEqual(DateTime.MinValue,SIn.DateT(""),culture.Name);
					Assert.AreEqual(0m,SIn.Decimal(""),culture.Name);
					Assert.AreEqual(DateTime.MinValue,SIn.Date("13/13/2026"),culture.Name);
				});
			}
		}

	}
}
