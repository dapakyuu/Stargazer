# Penghubung Stargazer: dijalankan Chrome atau Firefox (native messaging) supaya tombol di extension bisa menyalakan
# model lokal, Claude, dan server Python tanpa membuka file apa pun, dan memperbarui extension.
# Hanya ID extension yang terdaftar yang bisa memakainya.
#   tanpa opsi      : dijalankan browser; pesan JSON lewat stdin/stdout
#   -Run <nama>     : dijalankan penghubung sendiri; menyiapkan lalu menjalankan satu layanan (-Use = model lokalnya)
#   -Install <id>   : mendaftarkan penghubung untuk extension dengan ID itu
# Berkas ini sengaja hanya berisi ASCII, karena PowerShell 5.1 salah membaca UTF-8 tanpa BOM.
param([string]$Data = $PSScriptRoot, [string]$Run, [string]$Use, [string]$Install)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$VERSION = 3 # samakan dengan HELPER_VERSION di service.js
$HOST_NAME = 'com.stargazer.helper'
$PORTS = @{ server = 5566; plamo = 5567; claude = 5568 }
$SHELL = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

$Data = [IO.Path]::GetFullPath($Data)
$Logs = Join-Path $Data 'log'
$Python = Join-Path $Data 'python\tools\python.exe'
$Venv = Join-Path $Data '.venv\Scripts\python.exe'
$VenvDone = Join-Path $Data '.venv\installed.ok'
$Llama = Join-Path $Data 'plamo\llama-b13171'

$FILES = @{
  python = @{ label = 'Python'; size = 14515433; sha = '0eb85c2dfccccf1b17352de4c397f69194035b7d37149eacc16f1147d93de3b8'
    url = 'https://api.nuget.org/v3-flatcontainer/python/3.12.10/python.3.12.10.nupkg' }
  llama = @{ label = 'llama.cpp'; size = 25741203; sha = '5d91f747a77f5418ba825ec7f6b7a51c31fdbada720a51ad6ba3c3982525fbef'
    url = 'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-cpu-x64.zip' }
}
# Model lokal. Namanya sama dengan LOCAL_MODELS di service.js.
$HF = 'https://huggingface.co'
$MODELS = @{
  'plamo-0.8b' = @{ label = 'PLaMo 0.8B'; size = 573126848; sha = '70891ec70dc7ab4205745a38307867c2881b99239f20327927633abfe4bc9ec6'
    url = "$HF/pfnet/plamo-3-translate-0.8b-GGUF/resolve/main/plamo-3-translate-0.8b-Q4_K_M.gguf" }
  'plamo-2b' = @{ label = 'PLaMo 2B'; size = 1807203040; sha = '1ffd9073afcc70e35ccc942428aa2b73d7aa2b9ea779bf504b775369e0276c13'
    url = "$HF/pfnet/plamo-3-translate-2b-GGUF/resolve/main/plamo-3-translate-2b-Q4_K_M.gguf" }
  'plamo-8b' = @{ label = 'PLaMo 8B'; size = 5280445728; sha = '94e5d3f91b421f7c8900ddaac27b11a19f7441426c954bbb25a2fd60a1640187'
    url = "$HF/pfnet/plamo-3-translate-8b-GGUF/resolve/main/plamo-3-translate-8b-Q4_K_M.gguf" }
}
function Get-ModelPath($use) { Join-Path $Data "plamo\$(Split-Path $MODELS[$use].url -Leaf)" }

function Write-Text($path, $text) { [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false)) }

# Baris terakhir yang berisi, walau berkasnya sedang ditulis proses lain.
function Get-LastLine($path) {
  if (-not (Test-Path -LiteralPath $path)) { return '' }
  $file = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
  try {
    $size = [Math]::Min(4096, $file.Length)
    [void]$file.Seek(-$size, 'End')
    $bytes = New-Object byte[] $size
    $read = $file.Read($bytes, 0, $size)
  } finally { $file.Close() }
  $line = [Text.Encoding]::UTF8.GetString($bytes, 0, $read) -split '[\r\n]+' | Where-Object { $_.Trim() } | Select-Object -Last 1
  if (-not $line) { return '' }
  $line = $line.Trim()
  $line.Substring(0, [Math]::Min(200, $line.Length))
}

function Test-Listening($name) {
  $all = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
  [bool]($all | Where-Object { $_.Port -eq $PORTS[$name] })
}

# ---------- Mendaftarkan ----------
if ($Install) {
  $firefox = $Install -match '^[\w.-]+@[\w.-]+$' # ID Chrome berupa 32 huruf, ID Firefox berbentuk seperti email
  if (-not $firefox -and $Install -notmatch '^[a-p]{32}$') { throw "ID extension tidak valid: $Install" }
  $same = $PSScriptRoot.TrimEnd('\') -eq $Data.TrimEnd('\')
  $script = if ($same) { '%~dp0helper.ps1' } else { Join-Path $PSScriptRoot 'helper.ps1' }
  $launcher = Join-Path $Data 'stargazer-host.bat' # hanya dipanggil browser, tidak perlu dibuka
  [IO.File]::WriteAllText($launcher, "@`"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe`" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" -Data `"%~dp0.`"`r`n", [Text.Encoding]::Default)
  $about = @{ name = $HOST_NAME; description = 'Stargazer'; path = $launcher; type = 'stdio' }
  if ($firefox) { $about.allowed_extensions = @($Install) } else { $about.allowed_origins = @("chrome-extension://$Install/") }
  $manifest = Join-Path $Data $(if ($firefox) { 'stargazer-host-firefox.json' } else { 'stargazer-host.json' })
  Write-Text $manifest ($about | ConvertTo-Json)
  $key = "HKCU:\Software\$(if ($firefox) { 'Mozilla' } else { 'Google\Chrome' })\NativeMessagingHosts\$HOST_NAME"
  if (-not (Test-Path $key)) { [void](New-Item $key -Force) }
  Set-Item $key -Value $manifest
  return
}

[void](New-Item -ItemType Directory -Force $Logs)
$stateOf = { param($name) Join-Path $Logs "$name.state" }
$pidOf = { param($name) Join-Path $Logs "$name.pid" }
$useOf = { param($name) Join-Path $Logs "$name.model" }

# ---------- Satu layanan: siapkan, lalu jalankan ----------
if ($Run) {
  $state = & $stateOf $Run
  function Set-State($kind, $text, $progress = '') {
    try { Write-Text $state "$kind|$progress|$text" } catch [IO.IOException] {} # sedang dibaca; giliran berikutnya
  }

  function Start-Logged($exe, $list) {
    $out = Join-Path $Logs "$Run.log"; $err = Join-Path $Logs "$Run.err.log"
    $quoted = $list | ForEach-Object { if ($_ -match '\s') { "`"$_`"" } else { $_ } }
    $p = Start-Process $exe -ArgumentList $quoted -WorkingDirectory $Data -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    [void]$p.Handle # tanpa ini ExitCode kosong
    $p
  }
  # Menunggu sampai selesai; baris log terakhir menjadi keterangan di extension selama layanannya belum siap.
  function Invoke-Logged($text, $exe, $list) {
    Set-State 'busy' $text
    $p = Start-Logged $exe $list
    while (-not $p.WaitForExit(700)) {
      if (-not (Test-Listening $Run)) {
        $line = Get-LastLine (Join-Path $Logs "$Run.log")
        Set-State 'busy' $(if ($line) { $line } else { $text })
      }
    }
    if ($p.ExitCode) {
      $why = Get-LastLine (Join-Path $Logs "$Run.err.log")
      if (-not $why) { $why = Get-LastLine (Join-Path $Logs "$Run.log") }
      throw $(if ($why) { $why } else { "$text gagal ($($p.ExitCode))" })
    }
  }

  function Get-File($f, $to) {
    $part = "$to.part"; $text = "Mengunduh $($f.label)"
    [void](New-Item -ItemType Directory -Force (Split-Path $to))
    Set-State 'busy' $text 0
    $have = if (Test-Path -LiteralPath $part) { (Get-Item -LiteralPath $part).Length } else { 0 }
    if ($have -lt $f.size) {
      $p = Start-Logged (Join-Path $env:SystemRoot 'System32\curl.exe') @('-L', '--fail', '-sS', '-C', '-', '-o', $part, $f.url)
      while (-not $p.WaitForExit(500)) {
        $have = if (Test-Path -LiteralPath $part) { (Get-Item -LiteralPath $part).Length } else { 0 }
        Set-State 'busy' $text ([Math]::Min(1, $have / $f.size)).ToString('0.000', [Globalization.CultureInfo]::InvariantCulture)
      }
      if ($p.ExitCode) { throw "$text gagal. Cek koneksi internet, lalu coba lagi." }
    }
    Set-State 'busy' "Memeriksa $($f.label)"
    if ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -ne $f.sha) {
      Remove-Item -LiteralPath $part
      throw "Unduhan $($f.label) rusak."
    }
    Move-Item -LiteralPath $part $to -Force
  }
  function Expand-To($zip, $dir) {
    Set-State 'busy' 'Membuka paket'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $tmp = "$dir.tmp" # baru diberi nama asli setelah lengkap
    if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $tmp)
    Move-Item -LiteralPath $tmp $dir
    Remove-Item -LiteralPath $zip
  }
  # Python sendiri di folder data, jadi tidak bergantung pada yang terpasang di komputer.
  function Get-Python {
    if (-not (Test-Path -LiteralPath $Python)) {
      $zip = Join-Path $Data 'python.zip'
      Get-File $FILES.python $zip
      Expand-To $zip (Join-Path $Data 'python')
    }
    $Python
  }

  try {
    $env:STARGAZER_DATA = $Data
    $env:PYTHONUTF8 = '1'
    $env:PYTHONUNBUFFERED = '1'
    $env:PYTHONDONTWRITEBYTECODE = '1' # folder berawalan "_" di dalam extension membuat Chrome menolak memuatnya
    if ($Run -eq 'plamo') {
      $exe = Join-Path $Llama 'llama-server.exe'
      if (-not (Test-Path -LiteralPath $exe)) {
        $zip = Join-Path $Data 'plamo\llama.zip'
        Get-File $FILES.llama $zip
        if (Test-Path -LiteralPath $Llama) { Remove-Item -LiteralPath $Llama -Recurse -Force } # sisa pemasangan yang tidak lengkap
        Expand-To $zip $Llama
      }
      $file = Get-ModelPath $Use; $label = $MODELS[$Use].label
      if (-not (Test-Path -LiteralPath $file)) { Get-File $MODELS[$Use] $file }
      Set-State 'busy' "Memuat $label"
      # Alias dipakai extension untuk memastikan model yang menjawab memang yang dipilih.
      $p = Start-Logged $exe @('-m', $file, '--alias', $Use, '--host', '127.0.0.1', '--port', $PORTS.plamo, '-c', '4096', '-np', '1', '--swa-full')
      $p.WaitForExit()
      throw "$label berhenti sendiri. Mungkin memori komputernya tidak cukup, coba model yang lebih kecil."
    }
    if ($Run -eq 'claude') {
      $py = if (Test-Path -LiteralPath $Venv) { $Venv } else { Get-Python }
      Invoke-Logged 'Menyalakan penghubung Claude' $py @((Join-Path $PSScriptRoot 'claude_bridge.py'))
      throw 'Penghubung Claude berhenti sendiri.'
    }
    if ($Run -eq 'server') {
      if (-not (Test-Path -LiteralPath $VenvDone)) {
        if (-not (Test-Path -LiteralPath $Venv)) { Invoke-Logged 'Menyiapkan Python' (Get-Python) @('-m', 'venv', (Join-Path $Data '.venv')) }
        Invoke-Logged 'Memasang pustaka server' $Venv @('-m', 'pip', 'install', '--no-input', '--disable-pip-version-check', '-r', (Join-Path $PSScriptRoot 'requirements.txt'))
        Write-Text $VenvDone 'ok'
      }
      Invoke-Logged 'Memuat model server' $Venv @((Join-Path $PSScriptRoot 'stargazer_server.py'))
      throw 'Server berhenti sendiri.'
    }
    throw "layanan tidak dikenal: $Run"
  } catch {
    Set-State 'error' ($_.Exception.Message -replace '[\r\n|]+', ' ')
  }
  return
}

# ---------- Dijalankan browser ----------
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
$started = @{}

function Read-Bytes($count) {
  $buffer = New-Object byte[] $count
  $got = 0
  while ($got -lt $count) {
    $n = $stdin.Read($buffer, $got, $count - $got)
    if ($n -le 0) { return $null } # browser ditutup atau extension dimuat ulang
    $got += $n
  }
  , $buffer
}
function Send-Reply($reply) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($reply | ConvertTo-Json -Compress -Depth 4))
  $stdout.Write([BitConverter]::GetBytes([int]$bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

# Proses layanan yang masih hidup, termasuk sisa penghubung sebelumnya yang mati mendadak.
function Get-Worker($name) {
  $file = & $pidOf $name
  if (-not (Test-Path -LiteralPath $file)) { return $null }
  $id, $ticks = (Get-Content -LiteralPath $file -Raw).Trim() -split ' '
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  if ($p -and "$($p.StartTime.Ticks)" -eq $ticks) { return $p }
  $null
}
function Stop-One($name) {
  $p = Get-Worker $name
  if ($p) { Start-Process taskkill.exe -ArgumentList "/PID $($p.Id) /T /F" -WindowStyle Hidden -Wait }
  foreach ($f in (& $pidOf $name), (& $stateOf $name), (& $useOf $name)) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f } }
}
# Model lokal yang sedang dipakai layanan ini; kosong kalau tidak jalan atau dijalankan dari luar.
function Get-Used($name) {
  $file = & $useOf $name
  if ((Get-Worker $name) -and (Test-Path -LiteralPath $file)) { [IO.File]::ReadAllText($file) } else { '' }
}
function Start-One($name, $use) {
  if (Get-Worker $name) {
    if ((Get-Used $name) -eq $use) { return }
    Stop-One $name # ganti model
  }
  if (Test-Listening $name) { return }
  Write-Text (& $stateOf $name) 'busy||Menyiapkan'
  $line = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Data `"$Data`" -Run $name$(if ($use) { " -Use $use" })"
  $p = Start-Process $SHELL -ArgumentList $line -WindowStyle Hidden -PassThru
  Write-Text (& $useOf $name) $use
  Write-Text (& $pidOf $name) "$($p.Id) $($p.StartTime.Ticks)"
  $started[$name] = $true
}
function Test-Ready($name) {
  if (-not (Test-Listening $name)) { return $false }
  if ($name -ne 'plamo') { return $true }
  try { # llama-server sudah membuka port sebelum modelnya selesai dimuat
    $req = [Net.WebRequest]::Create("http://127.0.0.1:$($PORTS.plamo)/health")
    $req.Timeout = 1500; $req.Proxy = $null
    $req.GetResponse().Close()
    $true
  } catch { $_.Exception.InnerException -is [Net.WebException] -and $_.Exception.InnerException.Status -eq 'Timeout' } # sibuk menerjemahkan
}
function Get-Status($name, $use) {
  $worker = [bool](Get-Worker $name)
  $installed = switch ($name) {
    'plamo' { (Test-Path -LiteralPath (Get-ModelPath $use)) -and (Test-Path -LiteralPath $Llama) }
    'server' { Test-Path -LiteralPath $VenvDone }
    default { $true }
  }
  $s = @{ version = $VERSION; state = 'off'; text = ''; progress = $null; own = $worker; installed = $installed; model = (Get-Used $name) }
  if (Test-Ready $name) { $s.state = 'on'; return $s }
  $file = & $stateOf $name
  $kind, $progress, $text = '', '', ''
  if (Test-Path -LiteralPath $file) {
    try { $kind, $progress, $text = [IO.File]::ReadAllText($file) -split '\|', 3 } catch [IO.IOException] {}
  }
  if ($worker) {
    $s.state = 'busy'; $s.text = "$text"
    if ($progress) { $s.progress = [double]::Parse($progress, [Globalization.CultureInfo]::InvariantCulture) }
  } elseif ($kind -eq 'error') {
    $s.state = 'error'; $s.text = "$text"
    if (Test-Path -LiteralPath (& $useOf $name)) { $s.model = [IO.File]::ReadAllText((& $useOf $name)) } # model yang gagal
  }
  $s
}

# ---------- Memperbarui extension di Chrome dan Edge (yang meminta: update.js) ----------
$RELEASES = 'https://github.com/dapakyuu/Stargazer/releases/download'
$Stage = Join-Path $Data 'update'

function Get-ExtensionVersion($dir) {
  $about = [IO.File]::ReadAllText((Join-Path $dir 'manifest.json')) | ConvertFrom-Json
  if ($about.name -ne 'Stargazer') { throw 'Isi folder extension tidak dikenal.' }
  [version]$about.version
}
function Save-Update($version, $sha) {
  $dir = Join-Path $Stage $sha
  if (Test-Path -LiteralPath $dir) { return }
  if (Test-Path -LiteralPath $Stage) { Remove-Item -LiteralPath $Stage -Recurse -Force } # unduhan versi sebelumnya
  [void](New-Item -ItemType Directory -Force $Stage)
  $zip = Join-Path $Stage 'new.zip'
  Push-Location -LiteralPath $Stage
  & (Join-Path $env:SystemRoot 'System32\curl.exe') -sSL --fail --max-time 600 -o new.zip "$RELEASES/v$version/Stargazer-Chrome-$version.zip"
  Pop-Location
  if ($LASTEXITCODE) { throw 'Unduhan gagal. Cek koneksi internet, lalu coba lagi.' }
  if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $sha) { throw 'Unduhannya rusak.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, "$dir.tmp")
  if ((Get-ExtensionVersion "$dir.tmp\Stargazer") -ne [version]$version) { throw 'Versi di dalam unduhan tidak cocok.' }
  Move-Item -LiteralPath "$dir.tmp" $dir # baru diberi nama asli setelah lengkap
  Remove-Item -LiteralPath $zip
}
# Browser tidak memberi tahu extension letak foldernya. ID-nya adalah hash dari alamat folder itu, jadi dari semua
# alamat folder di berkas pengaturan browser hanya yang hash-nya sama yang dipakai.
function Find-Extension($id) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $files = Get-ChildItem "$env:LOCALAPPDATA\*\User Data\*\*Preferences", "$env:LOCALAPPDATA\*\*\User Data\*\*Preferences" -File -ErrorAction SilentlyContinue
  foreach ($file in $files) {
    try { $text = [IO.File]::ReadAllText($file.FullName) } catch [IO.IOException] { continue }
    foreach ($m in [regex]::Matches($text, '"path":"([A-Za-z]:(?:[^"\\]|\\.)+)"')) {
      $path = [regex]::Unescape($m.Groups[1].Value)
      $hash = $sha.ComputeHash([Text.Encoding]::Unicode.GetBytes($path))[0..15]
      $made = -join ($hash | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })
      if ($made -eq $id -and (Test-Path -LiteralPath (Join-Path $path 'manifest.json'))) { return $path }
    }
  }
  throw 'Folder extension tidak ditemukan.'
}
# manifest.json paling akhir: kalau terputus di tengah jalan, versinya masih yang lama sehingga pemasangannya diulang.
function Copy-Into($from, $to) {
  Get-ChildItem -LiteralPath $from -Force | Sort-Object { $_.Name -eq 'manifest.json' } | Copy-Item -Destination $to -Recurse -Force
}
function Install-Update($version, $sha, $id) {
  $to = Find-Extension $id
  if ((Get-ExtensionVersion $to) -ge [version]$version) { return } # sudah ditimpa lewat browser lain; tinggal dimuat ulang
  for ($up = $to; $up; $up = [IO.Path]::GetDirectoryName($up)) {
    if (Test-Path -LiteralPath (Join-Path $up '.git')) { throw 'Folder extension ini repo git, jadi perbarui lewat git pull.' }
  }
  $new = Join-Path $Stage "$sha\Stargazer"
  if (-not (Test-Path -LiteralPath $new)) { throw 'Unduhannya sudah tidak ada.' }
  $old = Join-Path $Stage 'old'
  if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Recurse -Force }
  Copy-Item -LiteralPath $to $old -Recurse
  try { Copy-Into $new $to } catch {
    $why = $_.Exception.Message
    try { Copy-Into $old $to } catch {}
    throw "Folder extension tidak bisa ditimpa. $why"
  }
  # Penghubung hasil Pasang-Stargazer.cmd ikut diperbarui. Kalau gagal, extension yang akan meminta memasangnya lagi.
  if ($PSScriptRoot.TrimEnd('\') -eq $Data.TrimEnd('\')) { try { Copy-Into (Join-Path $new 'helper') $PSScriptRoot } catch {} }
}

try {
  while ($true) {
    $head = Read-Bytes 4
    if ($null -eq $head) { break }
    $size = [BitConverter]::ToInt32($head, 0)
    if ($size -le 0 -or $size -gt 65536) { break }
    $body = Read-Bytes $size
    if ($null -eq $body) { break }
    $msg = [Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json
    if ($msg.cmd -in 'fetch', 'apply') {
      $reply = @{ update = $true; ok = $true }
      $turn = New-Object Threading.Mutex $false, 'StargazerUpdate' # dua browser bisa memintanya bersamaan
      try {
        try { [void]$turn.WaitOne() } catch [Threading.AbandonedMutexException] {}
        if ("$($msg.version)" -notmatch '^\d+(\.\d+){1,3}$' -or "$($msg.sha)" -notmatch '^[0-9a-f]{64}$' -or "$($msg.extension)" -notmatch '^[a-p]{32}$') { throw 'Permintaan tidak dikenal.' }
        if ($msg.cmd -eq 'fetch') { Save-Update $msg.version $msg.sha } else { Install-Update $msg.version $msg.sha $msg.extension }
      } catch { $reply.ok = $false; $reply.error = $_.Exception.Message } finally { $turn.Close() }
      Send-Reply $reply
      continue
    }
    try {
      $name = "$($msg.name)"
      if (-not $PORTS.ContainsKey($name)) { throw 'layanan tidak dikenal' }
      $use = if ($name -eq 'plamo') { "$($msg.model)" } else { '' }
      if ($name -eq 'plamo' -and -not $MODELS.ContainsKey($use)) { throw 'model tidak dikenal' }
      if ($msg.cmd -eq 'start') { Start-One $name $use } elseif ($msg.cmd -eq 'stop') { Stop-One $name }
      Send-Reply @{ id = $msg.id; ok = $true; result = (Get-Status $name $use) }
    } catch {
      Send-Reply @{ id = $msg.id; ok = $false; error = $_.Exception.Message }
    }
  }
} finally {
  foreach ($name in @($started.Keys)) { Stop-One $name }
}
