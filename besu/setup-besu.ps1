# Jana rangkaian Hyperledger Besu (QBFT, 1 validator) — jalankan SEKALI sahaja.
#
#   powershell -ExecutionPolicy Bypass -File besu\setup-besu.ps1
#
# Hasil (dalam besu\network\, TIDAK di-commit kerana mengandungi kunci peribadi):
#   network\genesis.json      blok genesis + validator QBFT
#   network\node\key          kunci peribadi nod validator
#   network\node\key.pub      kunci awam nod
#
# Jalankan semula dengan -Force untuk jana rangkaian BAHARU (rantaian lama mesti dipadam:
#   docker compose down; docker volume rm hafa-mobile_hafa_besu_data).

param([switch]$Force)
$ErrorActionPreference = 'Stop'

$besuDir = $PSScriptRoot
$network = Join-Path $besuDir 'network'
$image = 'hyperledger/besu:26.12.0'

if ((Test-Path (Join-Path $network 'genesis.json')) -and -not $Force) {
    Write-Host "Rangkaian sudah wujud di $network (guna -Force untuk jana semula)." -ForegroundColor Yellow
    exit 0
}
if (Test-Path $network) { Remove-Item -Recurse -Force $network }

$tmp = Join-Path $besuDir '.generated'
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }

Write-Host 'Menjana genesis + kunci validator...' -ForegroundColor Cyan
# Nota: Besu 26.x menjana fail dengan betul tetapi kemudian keluar dengan ralat
# "Output directory already exists" (arahan diproses dua kali). Jadi kita semak fail
# yang dihasilkan, bukan kod keluar.
$ErrorActionPreference = 'Continue'
docker run --rm -v "${besuDir}:/besu" $image operator generate-blockchain-config `
    --config-file=/besu/qbftConfig.json --to=/besu/.generated --private-key-file-name=key 2>&1 | Out-Null
$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $tmp 'genesis.json')) -or -not (Test-Path (Join-Path $tmp 'keys'))) {
    throw 'besu operator generate-blockchain-config gagal (tiada genesis.json / keys)'
}

$keyDir = Get-ChildItem (Join-Path $tmp 'keys') -Directory | Select-Object -First 1
New-Item -ItemType Directory -Force (Join-Path $network 'node') | Out-Null
Copy-Item (Join-Path $tmp 'genesis.json') (Join-Path $network 'genesis.json')
Copy-Item (Join-Path $keyDir.FullName 'key') (Join-Path $network 'node\key')
Copy-Item (Join-Path $keyDir.FullName 'key.pub') (Join-Path $network 'node\key.pub')
Remove-Item -Recurse -Force $tmp

Write-Host "Siap. Alamat validator: $($keyDir.Name)" -ForegroundColor Green
Write-Host 'Seterusnya:  docker compose up -d' -ForegroundColor Green
