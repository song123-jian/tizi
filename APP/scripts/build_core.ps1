param([string[]]$Abis=@('x86_64','arm64-v8a'))
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
$go=Join-Path (Split-Path -Parent $root) 'clash-party-validation\go\bin\go.exe'
$ndk=Join-Path $root '.tools\android-ndk-r28c\toolchains\llvm\prebuilt\windows-x86_64\bin'
$env:CGO_ENABLED='1'
$env:GOOS='android'
$env:GOFLAGS='-mod=mod'
Push-Location (Join-Path $root 'core')
try {
    foreach($abi in $Abis) {
        if($abi -eq 'x86_64') { $env:GOARCH='amd64'; $env:CC=Join-Path $ndk 'x86_64-linux-android26-clang.cmd' }
        elseif($abi -eq 'arm64-v8a') {$env:GOARCH='arm64'; $env:CC=Join-Path $ndk 'aarch64-linux-android26-clang.cmd'}
        else {throw "Unsupported ABI $abi"}
        $out=Join-Path $root "app\src\main\jniLibs\$abi"
        New-Item -ItemType Directory -Path $out -Force | Out-Null
        & $go build -trimpath -tags 'cmfa,with_gvisor' -buildmode=c-shared -ldflags '-s -w -extldflags=-Wl,-z,max-page-size=16384' -o (Join-Path $out 'liblucky.so') .
        if($LASTEXITCODE -ne 0) {throw "Core build failed $abi"}
    }
} finally {Pop-Location}
