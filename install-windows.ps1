# Instala orchestra-hub en Claude Code y revisa los CLI externos.
# Uso:  powershell -ExecutionPolicy Bypass -File install-windows.ps1
# Solo cambia la configuración de plugins de Claude Code, y solo si el CLI `claude` está en el PATH.

$ErrorActionPreference = 'Continue'
$repo = 'luisflorest/orchestra-hub'

function Find-Cli($name) { (Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1).Source }

Write-Host "`n== 1. Plugin en Claude Code ==" -ForegroundColor Cyan
if (Find-Cli 'claude') {
    # El Orchestra original y este registran las mismas herramientas: se deja uno solo.
    claude plugin uninstall orchestra@orchestra 2>$null | Out-Null
    claude plugin uninstall orchestra@orchestra-windows 2>$null | Out-Null
    claude plugin marketplace add $repo
    claude plugin marketplace update orchestra-hub
    claude plugin install orchestra@orchestra-hub
} else {
    Write-Host "No encontré el CLI 'claude'. En la app de escritorio, escribe en el chat (una línea por mensaje):"
    Write-Host "  /plugin uninstall orchestra@orchestra      (solo si tenías el original)"
    Write-Host "  /plugin uninstall orchestra@orchestra-windows   (solo si tenías el fork simple)"
    Write-Host "  /plugin marketplace add $repo"
    Write-Host "  /plugin install orchestra@orchestra-hub"
}

Write-Host "`n== 2. CLI externos (opcionales) ==" -ForegroundColor Cyan
$clis = [ordered]@{
    codex    = 'Instalador oficial de Codex (codex.exe). La versión de npm deja solo un .cmd y Orchestra no puede pasarle tareas.'
    agy      = 'Antigravity CLI desde su sitio oficial; luego ejecuta "agy" una vez para iniciar sesión.'
    opencode = 'npm install -g opencode-ai   (modelos gratis; ejecuta "opencode" una vez)'
}
foreach ($name in $clis.Keys) {
    $exe = (where.exe $name 2>$null) | Select-Object -First 1
    if (-not $exe) { Write-Host ("  [falta] {0,-9} {1}" -f $name, $clis[$name]) -ForegroundColor Yellow; continue }
    $all = @(where.exe $name 2>$null)
    $hasExe = $all | Where-Object { $_ -match '\.exe$' }
    $shim = $all | Where-Object { $_ -match '\.cmd$' } | Select-Object -First 1
    if (-not $hasExe -and $shim) {
        # Orchestra sigue el shim de npm hasta el .exe que envuelve; si no hay .exe, no puede mandarle prompts.
        $wrapsExe = (Get-Content $shim -Raw) -match '\.exe'
        if (-not $wrapsExe) { Write-Host ("  [ojo]   {0,-9} {1} es un shim sin .exe: {2}" -f $name, $shim, $clis[$name]) -ForegroundColor Yellow; continue }
    }
    Write-Host ("  [ok]    {0,-9} {1}" -f $name, $exe) -ForegroundColor Green
}

Write-Host "`n== 3. Último paso ==" -ForegroundColor Cyan
Write-Host "Cierra y vuelve a abrir Claude Code. Orchestra lee el PATH y los modelos al arrancar:"
Write-Host "cada vez que instales o actualices un CLI, reinicia la app antes de usarlo.`n"
