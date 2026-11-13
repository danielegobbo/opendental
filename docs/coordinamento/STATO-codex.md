esecutore: codex
compito: C20-setuptest-pubblici
stato: completato
aggiornato: 2026-11-13 13:03
fatto: Tre dichiarazioni SetupTest rese public void di istanza; ricerca chiamanti e derivazioni completata, diff minimo verificato; ISTRUZIONI.md riletto integralmente prima della chiusura.
in corso: nessuno
prossimo: Build e discovery vstest del coordinatore; verificare anche i TestCleanup segnalati sotto, non modificati perche fuori perimetro.

## Ricerca dei chiamanti

Eseguiti prima della modifica:

```powershell
rg -n 'SetupTest\s*\(' UnitTests -g '*.cs'
rg -n '\bSetupTest\b' UnitTests -g '*.cs'
rg -n 'AdjustmentsTests|LimitedBetaFeatureTests|ChartModulesTests' UnitTests -g '*.cs'
rg -n ':\s*(AdjustmentsTests|LimitedBetaFeatureTests|ChartModulesTests)\b|\b(AdjustmentsTests|LimitedBetaFeatureTests|ChartModulesTests)\s*\.\s*SetupTest\b' UnitTests -g '*.cs'
```

Nessuna chiamata esplicita ai tre metodi interessati, nessun riferimento come method group individuato e nessuna classe derivata dai tre tipi trovata nel progetto. Nei tre file SetupTest compare soltanto nella propria dichiarazione; tutti e tre i tipi derivano direttamente da TestBase.

La ricerca generale trova chiamate esplicite in UnitTests/UnitTests/EtransTests.cs (per esempio :113, :457): appartengono al diverso metodo EtransTests.SetupTest(string eraResourceName=null), dichiarato a riga 58, e non richiedono adattamenti. Altre occorrenze sono dichiarazioni di omonimi in classi indipendenti o commenti. Non occorrono modifiche ai chiamanti.

## Diff esatto

Una sola dichiarazione cambiata per file: AdjustmentsTests.cs:26 e LimitedBetaFeatureTests.cs:20 da protected static void a public void; ChartModulesTests.cs:17 da private void a public void. Corpi e attributi invariati.

```diff
diff --git a/UnitTests/UnitTests/AdjustmentsTests.cs b/UnitTests/UnitTests/AdjustmentsTests.cs
index 0a807ba..331cc46 100644
--- a/UnitTests/UnitTests/AdjustmentsTests.cs
+++ b/UnitTests/UnitTests/AdjustmentsTests.cs
@@ -26 +26 @@ namespace UnitTests.Adjustments_Tests {
-		protected static void SetupTest() {
+		public void SetupTest() {
diff --git a/UnitTests/UnitTests/ChartModulesTests.cs b/UnitTests/UnitTests/ChartModulesTests.cs
index 8a9bca6..1d38a25 100644
--- a/UnitTests/UnitTests/ChartModulesTests.cs
+++ b/UnitTests/UnitTests/ChartModulesTests.cs
@@ -17 +17 @@ namespace UnitTests.ChartModules_Tests {
-		private void SetupTest() {
+		public void SetupTest() {
diff --git a/UnitTests/UnitTests/LimitedBetaFeatureTests.cs b/UnitTests/UnitTests/LimitedBetaFeatureTests.cs
index bdf6c64..b9cde2f 100644
--- a/UnitTests/UnitTests/LimitedBetaFeatureTests.cs
+++ b/UnitTests/UnitTests/LimitedBetaFeatureTests.cs
@@ -20 +20 @@ namespace UnitTests.LimitedBetaFeatureTests {
-		protected static void SetupTest() {
+		public void SetupTest() {
```

## Verifiche e limiti

- Riletti CLAUDE.md e BUILD-NOTES.md. Verificato che le tre firme finali siano public void SetupTest(), senza parametri e ancora precedute da TestInitialize.
- Controllo in memoria prima/dopo: soltanto una riga differente per file. Git numstat: 1 aggiunta/1 rimozione per ciascuno, 3 aggiunte/3 rimozioni totali.
- Preservati tutti i byte estranei alle dichiarazioni, BOM e terminatori originali: AdjustmentsTests e LimitedBetaFeatureTests hanno CRLF, ChartModulesTests usa LF gia prima della modifica e non e stato normalizzato.
- git -c core.whitespace=cr-at-eol diff --check passato; diff riletto.
- Nessuna build, esecuzione test, discovery o connessione DB, come richiesto. L'effettiva inclusione delle classi nel runner resta da verificare al coordinatore.

## Osservazione fuori perimetro, senza correzione

UnitTests/UnitTests/AdjustmentsTests.cs:39-40 e UnitTests/UnitTests/LimitedBetaFeatureTests.cs:25-26 hanno ancora TestCleanup su protected static void TearDownTest(). La firma e stata letta nel codice; potrebbe causare un ulteriore rifiuto da parte del runner anche dopo la correzione di SetupTest. Non e stato riprodotto in questa esecuzione e non e stato modificato: l'incarico autorizza esclusivamente SetupTest ed eventuali suoi chiamanti. Il coordinatore dovra controllare le diagnostiche di discovery e assegnare separatamente l'eventuale correzione dei cleanup.
