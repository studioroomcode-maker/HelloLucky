param([string]$SdkRoot = "$env:LOCALAPPDATA\Android\Sdk")
$ErrorActionPreference = 'Stop'
$build = Join-Path $SdkRoot 'build-tools\36.0.0'
$android = Join-Path $SdkRoot 'platforms\android-35\android.jar'
$out = Join-Path $env:TEMP ('hl-local-receiver-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $out | Out-Null

function Invoke-ReceiverBuildStep {
    param([string]$Executable, [string[]]$Options)
    & $Executable @Options
    if ($LASTEXITCODE) { throw "$Executable failed with status $LASTEXITCODE" }
}

Push-Location -LiteralPath $out
try {
    Invoke-ReceiverBuildStep javac @('-source','8','-target','8','-classpath',$android,'-d','.',(Join-Path $PSScriptRoot 'ReadBackup.java'))
    Invoke-ReceiverBuildStep "$build\d8.bat" @('--lib',$android,'--min-api','24','--output','.', 'com\hellolucky\qareceiver\ReadBackup.class')
    Invoke-ReceiverBuildStep "$build\aapt2.exe" @('link','-o','raw.apk','-I',$android,'--manifest',(Join-Path $PSScriptRoot 'AndroidManifest.xml'))
    Invoke-ReceiverBuildStep jar @('uf','raw.apk','classes.dex')
    Invoke-ReceiverBuildStep "$build\zipalign.exe" @('4','raw.apk','aligned.apk')
    # Disposable signing material for this receiver only. Never read a user's keystore.
    Invoke-ReceiverBuildStep keytool @('-genkeypair','-keystore','receiver.p12','-storepass','android',
        '-keypass','android','-alias','receiver','-keyalg','RSA','-validity','7','-dname','CN=HelloLucky local test')
    Invoke-ReceiverBuildStep "$build\apksigner.bat" @('sign','--ks','receiver.p12','--ks-pass','pass:android','--out','receiver.apk','aligned.apk')
    Invoke-ReceiverBuildStep "$build\apksigner.bat" @('verify','receiver.apk')
    Write-Output (Join-Path $out 'receiver.apk')
} finally { Pop-Location }
