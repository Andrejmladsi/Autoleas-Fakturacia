# Autoleas Fakturacia - aktualizacia na najnovsiu verziu z GitHubu.
# Spusta sa dvojklikom na AKTUALIZOVAT.bat. Netreba administratora ani git.
# Ponecha subor .env (kluce a hesla) a priecinok s Node.js, ostatne subory prepise najnovsou verziou.
# Zmeny v databaze spravi aplikacia sama pri spusteni (src/migracie.js).
param([string]$Ciel = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Repo = 'Andrejmladsi/Autoleas-Fakturacia'
$Vetva = 'claude/project-thread-n4utc3'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
$Ciel = (Resolve-Path $Ciel).Path
function Krok($t) { Write-Host "  $t" }

Write-Host ''
Write-Host '  Autoleas Fakturacia - aktualizacia' -ForegroundColor Cyan
Write-Host ''

# 1. Najnovsia verzia na GitHube (ak sa nepodari zistit, stiahne sa aj tak)
$sha = $null; $popis = $null
try {
  $c = Invoke-RestMethod -UseBasicParsing -Uri "https://api.github.com/repos/$Repo/commits/$Vetva" -Headers @{ 'User-Agent' = 'autoleas-aktualizacia' }
  $sha = $c.sha
  $popis = ($c.commit.message -split "`n")[0]
} catch { }
$verziaSubor = Join-Path $Ciel '.verzia'
$doteraz = if (Test-Path $verziaSubor) { (Get-Content $verziaSubor -Raw).Trim() } else { '' }

if ($sha -and $sha -eq $doteraz) {
  Krok 'Mate najnovsiu verziu, nie je co stahovat.'
} else {
  # 2. Zastavit beziacu aplikaciu (iba node.exe, ktory spusta tuto aplikaciu)
  try {
    Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
      Where-Object { $_.CommandLine -like '*src\server.js*' } |
      ForEach-Object { Krok 'Zastavujem beziacu aplikaciu...'; Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep -Milliseconds 500
  } catch { }

  # 3. Stiahnut a rozbalit
  $tmp = Join-Path $env:TEMP ('autoleas-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $zip = Join-Path $tmp 'aplikacia.zip'
    Krok 'Stahujem najnovsiu verziu z GitHubu...'
    Invoke-WebRequest -UseBasicParsing -Uri "https://codeload.github.com/$Repo/zip/refs/heads/$Vetva" -OutFile $zip
    Krok 'Rozbalujem...'
    Expand-Archive -Path $zip -DestinationPath (Join-Path $tmp 'x') -Force
    $zdroj = Get-ChildItem (Join-Path $tmp 'x') -Directory | Select-Object -First 1
    if (-not $zdroj -or -not (Test-Path (Join-Path $zdroj.FullName 'src\server.js'))) { throw 'Stiahnuty subor nema ocakavany obsah.' }

    # 4. Prepisat subory aplikacie. Subor .env a Node.js zostanu bez zmeny.
    Krok 'Kopirujem subory...'
    & robocopy $zdroj.FullName $Ciel /E /R:2 /W:1 /NFL /NDL /NJH /NJS /NP /XF .env .verzia /XD 'node-v*-win-x64' node .git | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Kopirovanie zlyhalo (kod $LASTEXITCODE). Zatvorte okno aplikacie a skuste to znova." }
  } finally {
    Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
  if ($sha) { Set-Content -Path $verziaSubor -Value $sha -Encoding ASCII }
  if ($popis) { Krok "Nainstalovana posledna zmena: $popis" } else { Krok 'Subory su aktualizovane.' }
}

# 5. Doplnit do .env nove nastavenia z .env.example (hodnoty ostanu prazdne)
$envSubor = Join-Path $Ciel '.env'
$vzor = Join-Path $Ciel '.env.example'
if ((Test-Path $envSubor) -and (Test-Path $vzor)) {
  $existujuce = @(Get-Content $envSubor | ForEach-Object { ($_ -split '=', 2)[0].Trim() })
  $chybajuce = @(Get-Content $vzor -Encoding UTF8 | Where-Object { $_ -match '^[A-Z_]+=' } |
    Where-Object { $existujuce -notcontains ($_ -split '=', 2)[0] } | ForEach-Object { ($_ -split '=', 2)[0] + '=' })
  if ($chybajuce.Count -gt 0) {
    Add-Content -Path $envSubor -Value ("`r`n# Doplnene pri aktualizacii - navod je v README.md`r`n" + ($chybajuce -join "`r`n"))
    Krok ('Do suboru .env som doplnil nove nastavenia: ' + ($chybajuce -join ', '))
  }
}

# 6. Spustit aplikaciu (databazu aktualizuje sama pri spusteni)
Krok 'Spustam aplikaciu...'
Start-Process -FilePath (Join-Path $Ciel 'SPUSTIT.bat') -WorkingDirectory $Ciel
Start-Sleep -Seconds 2
