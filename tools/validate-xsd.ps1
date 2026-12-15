# Autoleas Fakturacia - XSD validacia XML suboru voci oficialnym schemam STORMWARE POHODA (version_2).
# Pouziva .NET System.Xml.Schema (sucast Windows), ziadne dalsie instalacie.
# Pouzitie:  powershell -ExecutionPolicy Bypass -File tools\validate-xsd.ps1 -Path "C:\...\Autoleas_POHODA_2026-12-15_22fa.xml"
param([Parameter(Mandatory = $false)][string]$Path)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$schemaDir = Join-Path $root 'schemas'

if (-not $Path) {
  Add-Type -AssemblyName System.Windows.Forms
  $dlg = New-Object System.Windows.Forms.OpenFileDialog
  $dlg.Filter = 'XML (*.xml)|*.xml'
  $dlg.Title = 'Vyberte XML subor pre POHODU'
  if ($dlg.ShowDialog() -ne 'OK') { exit 2 }
  $Path = $dlg.FileName
}
if (-not (Test-Path $Path -PathType Leaf)) { Write-Host "Subor neexistuje: $Path" -ForegroundColor Red; exit 2 }

$set = New-Object System.Xml.Schema.XmlSchemaSet
$set.XmlResolver = New-Object System.Xml.XmlUrlResolver
$schemaErrors = New-Object System.Collections.Generic.List[string]
$set.add_ValidationEventHandler({ param($s, $e) $schemaErrors.Add("SCHEMA: " + $e.Message) })
$null = $set.Add('http://www.stormware.cz/schema/version_2/data.xsd', (Join-Path $schemaDir 'data.xsd'))
$set.Compile()

$settings = New-Object System.Xml.XmlReaderSettings
$settings.ValidationType = [System.Xml.ValidationType]::Schema
$settings.Schemas = $set
$settings.ValidationFlags = [System.Xml.Schema.XmlSchemaValidationFlags]::ReportValidationWarnings
$settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
$errors = New-Object System.Collections.Generic.List[string]
$settings.add_ValidationEventHandler({ param($s, $e) $errors.Add(("[{0}] riadok {1}, stlpec {2}: {3}" -f $e.Severity, $e.Exception.LineNumber, $e.Exception.LinePosition, $e.Message)) })

$reader = [System.Xml.XmlReader]::Create($Path, $settings)
try { while ($reader.Read()) { } } catch { $errors.Add("XML nie je syntakticky spravne: " + $_.Exception.Message) } finally { $reader.Close() }

# Pocet faktur v subore
[xml]$doc = Get-Content -LiteralPath $Path -Encoding UTF8 -Raw
$ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
$ns.AddNamespace('dat', 'http://www.stormware.cz/schema/version_2/data.xsd')
$ns.AddNamespace('inv', 'http://www.stormware.cz/schema/version_2/invoice.xsd')
$ns.AddNamespace('typ', 'http://www.stormware.cz/schema/version_2/type.xsd')
$count = $doc.SelectNodes('//inv:invoice', $ns).Count

Write-Host ""
Write-Host "Subor:   $Path"
Write-Host "Schemy:  $schemaDir (data.xsd, invoice.xsd, type.xsd + zavislosti)"
Write-Host "Faktur:  $count"
$all = @($schemaErrors) + @($errors)
if ($all.Count -eq 0) {
  Write-Host "VYSLEDOK: XML JE PLATNE podla XSD schem POHODY (version_2)." -ForegroundColor Green
  Write-Host "Poznamka: platnost XSD neznamena uspesny import - vysledok importu overte v POHODE."
  exit 0
} else {
  Write-Host "VYSLEDOK: XML NIE JE PLATNE ($($all.Count) chyb):" -ForegroundColor Red
  $all | ForEach-Object { Write-Host " - $_" -ForegroundColor Red }
  exit 1
}
