esecutore: codex
compito: C11-test-compilabili
stato: completato
aggiornato: 2026-11-13 12:06
fatto: Aggiornati i quattro file autorizzati per MSTest 2.2.10; controllati XML, versioni, HintPath, import e CRLF; nessun .cs modificato; ISTRUZIONI.md riletto integralmente prima della chiusura.
in corso: nessuno
prossimo: Restore packages.config e build Debug x86 da parte del coordinatore; eventuali errori residui in un compito successivo.

## Diff riassunto

- UnitTests/UnitTests.csproj: rimosso Microsoft.VisualStudio.QualityTools.UnitTestFramework 10.0.0.0; aggiunti Reference a Microsoft.VisualStudio.TestPlatform.TestFramework e Microsoft.VisualStudio.TestPlatform.TestFramework.Extensions con HintPath e Private=True. Import condizionale MSTest.TestAdapter.props in testa e .targets dopo Microsoft.CSharp.targets; target EnsureNuGetPackageBuildImports con errore esplicito se manca uno dei due import. Diff: 17 aggiunte, 1 rimozione.
- UnitTests/packages.config: aggiunti MSTest.TestFramework e MSTest.TestAdapter, entrambi 2.2.10 con targetFramework=net48. Mono.Cecil invariato. Diff: 2 aggiunte.
- UnitTestsCore/UnitTestsCore.csproj: stesso rimpiazzo del riferimento legacy con i due assembly del framework; incluso il nuovo packages.config come None. Nessun adapter o import di discovery. Diff: 11 aggiunte, 1 rimozione.
- UnitTestsCore/packages.config: file nuovo di 4 righe, con solo MSTest.TestFramework 2.2.10, targetFramework=net48.
- Nessuna modifica a sorgenti C#, using, configurazioni Debug/x86, assembly name, OutputType o altri riferimenti. Preservati BOM e terminatori esistenti; nuovo file in UTF-8 senza BOM e CRLF.

## Versione e scelta dei componenti

Scelta MSTest 2.2.10, uguale per framework e adapter: versione fissata della serie 2.2.x autorizzata, con asset desktop .NET Framework 4.5 compatibili con net48. Limita il salto dalla suite MSTest legacy ed evita in questo intervento una migrazione alle modifiche API/comportamentali della major 3. La compatibilita effettiva con tutte le API usate resta da verificare con la build; non e stata presunta dalla sola compatibilita del TFM. La pagina NuGet segnala questa versione come legacy/non mantenuta: scelta circoscritta alla migrazione richiesta, non proposta come versione corrente.

UnitTestsCore e una libreria di supporto: il controllo dei .cs ha trovato il using MSTest in Misc/MiscTestUtils.cs:8 e Assert.AreEqual a riga 22, senza attributi TestClass/TestMethod. Il framework fornisce Assert e le API associate; l'adapter serve invece alla discovery/esecuzione dei test di UnitTests. Includo entrambi gli assembly del pacchetto framework come avverrebbe con l'installazione packages.config; in Core non serve MSTest.TestAdapter.

## HintPath esatti, relativi a ENTRAMBI i progetti

```text
..\packages\MSTest.TestFramework.2.2.10\lib\net45\Microsoft.VisualStudio.TestPlatform.TestFramework.dll
..\packages\MSTest.TestFramework.2.2.10\lib\net45\Microsoft.VisualStudio.TestPlatform.TestFramework.Extensions.dll
```

Corrispondono a questi file, che il restore deve produrre nella cartella condivisa del repository:

```text
D:\Progetti\opendental-src\packages\MSTest.TestFramework.2.2.10\lib\net45\Microsoft.VisualStudio.TestPlatform.TestFramework.dll
D:\Progetti\opendental-src\packages\MSTest.TestFramework.2.2.10\lib\net45\Microsoft.VisualStudio.TestPlatform.TestFramework.Extensions.dll
```

Import adapter esatti, solo per UnitTests:

```text
..\packages\MSTest.TestAdapter.2.2.10\build\net46\MSTest.TestAdapter.props
..\packages\MSTest.TestAdapter.2.2.10\build\net46\MSTest.TestAdapter.targets
```

Per net48 la variante adapter desktop net46 e preferibile a Desktop.Legacy/net45; non confonderla con il framework, che distribuisce le DLL in lib/net45. I props dell'adapter aggiungono alla copia in output adapter, servizi di piattaforma e AdapterUtilities; i targets gestiscono le risorse localizzate. Il pacchetto completo deve essere ripristinato, non soltanto le DLL citate negli HintPath. Non necessari Microsoft.NET.Test.Sdk o conversione del progetto in SDK-style per questo adattamento desktop packages.config.

## Fonti e verifiche statiche

Letti BUILD-NOTES.md prima di cambiare i csproj, CLAUDE.md e i riferimenti esistenti. Consultati in sola lettura i metadati pubblici e i sorgenti Microsoft del tag v2.2.10 tramite strumenti web/GitHub, senza eseguire restore o scaricare pacchetti nel repository:

- Framework e compatibilita: https://www.nuget.org/packages/MSTest.TestFramework/2.2.10
- Adapter e compatibilita: https://www.nuget.org/packages/MSTest.TestAdapter/2.2.10
- Mapping delle due DLL a lib/net45: https://github.com/microsoft/testfx/blob/v2.2.10/src/Package/MSTest.TestFramework.nuspec
- Mapping degli import desktop a build/net46: https://github.com/microsoft/testfx/blob/v2.2.10/src/Package/MSTest.TestAdapter.nuspec
- Contenuto degli import: https://github.com/microsoft/testfx/blob/v2.2.10/src/Adapter/Build/Desktop/MSTest.TestAdapter.props e https://github.com/microsoft/testfx/blob/v2.2.10/src/Adapter/Build/Desktop/MSTest.TestAdapter.targets

Parsing XML riuscito su tutti e quattro i file. Controllati: due Reference framework per progetto, versione 2.2.10 coerente, targetFramework net48 nei nuovi pacchetti, un solo None packages.config per progetto, due import e due guardie per l'adapter solo in UnitTests. Nessun riferimento QualityTools residuo nei quattro file. git -c core.whitespace=cr-at-eol diff --check superato sui tre file gia tracciati; nuovo packages.config riletto e verificato come XML/CRLF. Diff riletto, senza riformattazione globale.

## Resta da verificare al coordinatore

- Non eseguiti MSBuild, restore, compilazione o test, come richiesto. I percorsi sono verificati contro i manifesti ufficiali, non contro pacchetti ripristinati localmente, che qui non sono presenti.
- Ripristinare entrambi i packages.config sotto <repo>\packages (non solo nella cache NuGet globale), usando RestorePackagesConfig=true. Con gli import condizionali il restore puo valutare il progetto prima che i pacchetti esistano; EnsureNuGetPackageBuildImports scatta prima di PrepareForBuild.
- Compilare UnitTests/UnitTests.csproj in Debug|x86, includendo UnitTestsCore, e confermare scomparsa di CS0234 e risoluzione dei due nuovi assembly; controllare eventuali altre API MSTest legacy incompatibili o riferimenti proprietari mancanti senza modifiche preventive fuori perimetro.
- Verificare copia in output degli assembly framework e dell'adapter, quindi discovery con il runner previsto prima di eventuali test DB. Non e attestata una build riuscita; l'esecuzione dei test contro il database non rientra in questo intervento.
