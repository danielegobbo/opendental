using System;
using System.Collections.Generic;
using System.Data;
using DataConnectionBase;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using MySqlConnector;

namespace UnitTests {
	///<summary>Regression tests for DataConnection query errors and CHECK TABLE results. Requires the dedicated test database.</summary>
	[TestClass]
	public class DataConnectionRobustnessTests:TestBase {

		[TestMethod]
		public void DataConnectionRobustnessTests_IsTableCrashed_MissingTableIsNotHealthy() {
			string tableName="c15_missing_"+Guid.NewGuid().ToString("N");
			Assert.IsTrue(DataConnection.IsTableCrashed(tableName),"A missing table must not be reported as a verified healthy table.");
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_IsTableCrashed_FailedCheckIsNotHealthy() {
			//An unbalanced identifier produces a real SQL syntax error without executing additional statements.
			Assert.IsTrue(DataConnection.IsTableCrashed("c15`invalid"),"An unsuccessful CHECK TABLE must not release the crashed-table monitor.");
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_IsTableCrashed_HealthyTable() {
			Assert.IsFalse(DataConnection.IsTableCrashed("preference"),"The test database preference table must return a verified OK status.");
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_GetTable_PreservesSqlExceptionStack() {
			using(DataConnection dataConnection=new DataConnection()) {
				MySqlException exception=Assert.ThrowsException<MySqlException>(() => dataConnection.GetTable("SELECT FROM",doAutoRetry:false));
				AssertSqlSyntaxException(exception);
			}
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_NonQ_PreservesSqlExceptionStack() {
			using(DataConnection dataConnection=new DataConnection()) {
				MySqlException exception=Assert.ThrowsException<MySqlException>(() => dataConnection.NonQ("INSERT INTO",false,"","",false));
				AssertSqlSyntaxException(exception);
			}
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_GetList_NullReaderPreservesSqlException() {
			using(DataConnection dataConnection=new DataConnection()) {
				//ExecuteReader fails before assigning the reader. Cleanup must not replace MySqlException with NullReferenceException.
				MySqlException exception=Assert.ThrowsException<MySqlException>(() => dataConnection.GetList<int>("SELECT FROM",record => record.GetInt32(0),doAutoRetry:false));
				AssertSqlSyntaxException(exception);
				List<int> listValues=dataConnection.GetList<int>("SELECT 7",record => record.GetInt32(0),doAutoRetry:false);
				CollectionAssert.AreEqual(new List<int> { 7 },listValues);
			}
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_GetCount_PreservesSqlExceptionStack() {
			using(DataConnection dataConnection=new DataConnection()) {
				MySqlException exception=Assert.ThrowsException<MySqlException>(() => dataConnection.GetCount("SELECT FROM",doRetryConn:false));
				AssertSqlSyntaxException(exception);
			}
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_GetScalar_PreservesSqlExceptionStack() {
			using(DataConnection dataConnection=new DataConnection()) {
				MySqlException exception=Assert.ThrowsException<MySqlException>(() => dataConnection.GetScalar("SELECT FROM",doRetryConn:false));
				AssertSqlSyntaxException(exception);
			}
		}

		[TestMethod]
		public void DataConnectionRobustnessTests_Queries_SuccessfulResults() {
			using(DataConnection dataConnection=new DataConnection()) {
				DataTable table=dataConnection.GetTable("SELECT 7",doAutoRetry:false);
				Assert.AreEqual(1,table.Rows.Count);
				Assert.AreEqual(7,Convert.ToInt32(table.Rows[0][0]));
				Assert.AreEqual("7",dataConnection.GetCount("SELECT 7",doRetryConn:false));
				Assert.AreEqual("7",dataConnection.GetScalar("SELECT 7",doRetryConn:false));
				Assert.AreEqual(0L,dataConnection.NonQ("DO 1",false,"","",false));
			}
		}

		///<summary>The internal RunDbAction frame is lost by throw ex in the public query method, but preserved by throw.</summary>
		private static void AssertSqlSyntaxException(MySqlException exception) {
			Assert.AreEqual(1064,exception.Number,"Expected a real SQL syntax error from the test server.");
			Assert.IsNotNull(exception.StackTrace);
			StringAssert.Contains(exception.StackTrace,"DataConnectionBase.DataConnection.RunDbAction");
		}
	}
}
