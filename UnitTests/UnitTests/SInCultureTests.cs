using System;
using System.Globalization;
using System.Threading;
using DataConnectionBase;
using Microsoft.VisualStudio.TestTools.UnitTesting;

namespace UnitTests {
	///<summary>Documents the accepted culture-dependent behaviour of SIn.Date, SIn.DateT and SIn.Decimal (C21).
	///SIn keeps the local user-input contract by choice; the persistence paths corrected in C18 now write invariant text.
	///Cross-culture text below documents reader limitations, not expected failures.
	///See docs/proposte-codice/culture-percorsi.md section 4 and CultureWriteTests for the corrected write paths.</summary>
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

		///<summary>Accepts the C21 choice: en-US date text read in pt-AO returns MinValue on parse failure (SIn.cs).
		///The C18 persistence fix writes invariant text instead; see docs/proposte-codice/culture-percorsi.md section 4.</summary>
		[TestMethod]
		public void SInCultureTests_EnUsTextReadInPtAo_ReturnsMinValue() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureEnUs,() => textDb=dateDb.ToString());
			RunWithCulture(_culturePtAo,() => Assert.AreEqual(DateTime.MinValue,SIn.Date(textDb)));
		}

		///<summary>Accepts the C21 choice: SIn.Date and SIn.DateT return MinValue for this en-US text in it-IT.
		///C18 corrected the relevant writers to invariant text; see docs/proposte-codice/culture-percorsi.md section 4.</summary>
		[TestMethod]
		public void SInCultureTests_EnUsTextReadInItIt_ReturnsMinValue() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureEnUs,() => textDb=dateDb.ToString());
			RunWithCulture(_cultureItIt,() => {
				Assert.AreEqual(DateTime.MinValue,SIn.Date(textDb));
				Assert.AreEqual(DateTime.MinValue,SIn.DateT(textDb));
			});
		}

		///<summary>Accepts the C21 choice: day-first text with month 13 cannot be read in en-US and returns MinValue.
		///C18 corrected the relevant writers to invariant text; see docs/proposte-codice/culture-percorsi.md section 4.</summary>
		[TestMethod]
		public void SInCultureTests_ItItTextReadInEnUs_ReturnsMinValue() {
			DateTime dateDb=new DateTime(2026,11,13,14,30,0);
			string textDb=null;
			RunWithCulture(_cultureItIt,() => textDb=dateDb.ToString());
			RunWithCulture(_cultureEnUs,() => Assert.AreEqual(DateTime.MinValue,SIn.Date(textDb)));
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

		///<summary>Accepts the C21 choice: SIn.Decimal uses Convert.ToDecimal with the current culture (SIn.cs).
		///In it-IT the dot is a group separator; conversion accepts irregular group sizes, so "1.5" is 15 and "1500.50" is 150050.
		///C18 corrected the relevant writers to invariant text with explicit compatible readers; it did not change SIn.Decimal.
		///See docs/proposte-codice/culture-percorsi.md section 4; this direct reader call documents its local-input contract.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_DbText_ItIt_ReadsAsGroupSeparator() {
			RunWithCulture(_cultureItIt,() => {
				Assert.AreEqual(15m,SIn.Decimal("1.5"));
				Assert.AreEqual(150050m,SIn.Decimal("1500.50"));
			});
		}

		///<summary>Accepts the C21 choice: pt-AO uses a comma decimal separator and space grouping; dotted text fails and returns 0.
		///C18 corrected the relevant writers to invariant text with explicit compatible readers; it did not change SIn.Decimal.
		///See docs/proposte-codice/culture-percorsi.md section 4; this direct reader call documents its local-input contract.</summary>
		[TestMethod]
		public void SInCultureTests_Decimal_DbText_PtAo_ReturnsZero() {
			RunWithCulture(_culturePtAo,() => {
				Assert.AreEqual(0m,SIn.Decimal("1.5"));
				Assert.AreEqual(0m,SIn.Decimal("1500.50"));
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
