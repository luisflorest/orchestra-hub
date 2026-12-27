# Orchestra Hub para Windows

Edición de [luisflorest/orchestra-windows](https://github.com/luisflorest/orchestra-windows) (fork MIT de [TheAlejo160/orchestra](https://github.com/TheAlejo160/orchestra)) para quien usa **Claude Code y Antigravity a la vez** y quiere repartir entre ambos la cuota semanal sin que se pisen los archivos. Del lado de Antigravity se usa orchestra-agy (el plugin de Antigravity). Si solo usas Claude Code, instala [orchestra-windows](https://github.com/luisflorest/orchestra-windows): es más simple.

El Orchestra original lanza todos los CLI externos (Codex, Antigravity/Gemini, OpenCode…) con `/bin/zsh`, que no existe en Windows. Sin este parche, todos aparecen como "not installed" y solo funcionan los subagentes de Claude.

## Qué cambia respecto al original

- **Los CLI se buscan en el PATH** con `where.exe` y se lanzan directo, sin shell. Si es un shim de npm, el mod lo sigue hasta el `.exe` que envuelve. El prompt nunca pasa por `cmd.exe`, así que no se corrompe.
- **Las rutas con espacios** en el perfil de usuario funcionan.
- **Las actualizaciones no borran el parche.** El marketplace se llama `orchestra-hub` y apunta a este repo, no al original ni al fork simple.
- **Modo ahorro.** Se activa cuando el uso semanal de Claude llega al 75 %. Desde ahí, Claude delega todo lo que un agente externo pueda hacer: primero a Gemini (`agy`), luego a los modelos gratis de OpenCode y después a Codex. Además deja de lanzar subagentes Opus o Sonnet y responde lo más corto posible. Se controla con `/orchestra saver auto|on|off`: `auto` es el valor por defecto, `on` lo fuerza aunque haya cuota y `off` lo apaga.
- **Orchestra Hub.** Se activa si existe `D:\Plugin\.orchestra-hub\PROTOCOL.md` (o la carpeta que indique `ORCHESTRA_HUB`), el mod se coordina por archivos con orchestra-agy (el plugin de Antigravity), el Orchestra de Antigravity:
  - **File Guard compartido:** un archivo bajo `D:\Plugin` que tiene tomado un agente de Antigravity (o de otra sesión de Claude) se rechaza a tus ediciones, nombrando a quién lo tiene.
  - **Cuotas:** publica el uso real de Claude y lee el de las otras plataformas para repartir el trabajo.
  - **Board:** mensajes y traspaso de tareas completas entre los dos Orchestras con `mcp__orchestra__board` action `hub`.
  - **Anti-bucle:** una sesión que otro Orchestra lanzó (`ORCHESTRA_HOP` ≥ 1) no delega a ningún CLI externo.

  El contrato completo está en el `PROTOCOL.md` del hub. Sin esa carpeta, el mod funciona igual que antes.
- **La tarjeta de cuotas queda vacía en Windows.** Sus lectores usan una terminal Unix. El resto del mod funciona igual.

En macOS y Linux se comporta igual que el original.

## Instalación (5 minutos)

**1. Instala el plugin.** En el chat de Claude Code (app de escritorio o terminal), envía cada línea como un mensaje aparte:

```
/plugin marketplace add luisflorest/orchestra-hub
```

```
/plugin install orchestra@orchestra-hub
```

Si ya tenías el Orchestra original o el fork simple, desinstálalo primero con `/plugin uninstall orchestra@orchestra` o `/plugin uninstall orchestra@orchestra-windows`. Todos registran las mismas herramientas, así que solo puede haber uno.

**1b. Crea la carpeta del hub.** Copia [hub/PROTOCOL.md](hub/PROTOCOL.md) a `D:\Plugin\.orchestra-hub\PROTOCOL.md` y agrega ahí un `.gitignore` con `*`. Si tus proyectos están en otra carpeta, crea el hub dentro de ella y define la variable de entorno `ORCHESTRA_HUB` con su ruta: el hub coordina los archivos que están bajo su carpeta padre. Las dos Orchestras deben apuntar al mismo hub.

Si tienes el CLI `claude` en el PATH, puedes hacer todo esto con el script:

```powershell
git clone https://github.com/luisflorest/orchestra-hub; powershell -ExecutionPolicy Bypass -File orchestra-hub\install-windows.ps1
```

El script también revisa qué CLI externos tienes y si Orchestra puede usarlos.

**2. Instala los CLI que quieras usar.** Todos son opcionales: sin ninguno, Orchestra reparte el trabajo solo entre modelos de Claude.

| CLI | Para qué | Cómo |
|---|---|---|
| `codex` | Implementación (plan de OpenAI) | Instalador oficial de Codex, que deja un `codex.exe`. **La versión de npm no sirve:** deja solo un `.cmd`, y Orchestra no le pasa prompts por `cmd.exe`. |
| `agy` | Lectura y contexto largo (Gemini; también Claude Opus/Sonnet con la cuota de Antigravity) | Antigravity CLI desde su sitio oficial. |
| `opencode` | Volumen con modelos gratis | `npm install -g opencode-ai` |

Ejecuta cada CLI una vez en tu terminal para iniciar sesión y aceptar la confianza de la carpeta. Si no lo haces, el mod lo ve bloqueado por un aviso.

**3. Reinicia Claude Code.** Orchestra lee el PATH y el catálogo de modelos al arrancar. Cada vez que instales o actualices un CLI, reinicia la app.

**4. Comprueba.** En una sesión nueva, pide: *"usa el delegate de orchestra con action probe"*. Cada modelo que responda queda marcado como disponible.

## Panel web

Con el Hub en el equipo, cada sesión deja corriendo un panel en <http://localhost:4777> y lo abre en el navegador integrado de la app de Claude. `/orchestra panel` lo vuelve a mostrar; en una sesión de terminal, que no tiene navegador integrado, usa el predeterminado. Muestra cuotas, modelos de OpenCode, tareas y revisiones. El botón **Refrescar cuotas** consulta los CLI de Claude, Codex y Antigravity sin gastar cuota. Necesita Node.js.

Su código está en `panel/` y sus pruebas corren con `node --test panel/servidor.test.mjs`. Guarda su historial en `orchestra-panel`, junto a la carpeta del Hub.

## Problemas frecuentes

- **Un CLI aparece como "not installed" aunque está instalado.** Reinicia la app. Si sigue igual, ejecuta `where.exe <cli>` en PowerShell. Si solo aparece un `.cmd`, ese CLI no tiene `.exe` (ver la tabla).
- **El CLI dice "BLOCKED-PROMPT" o no responde.** Ábrelo una vez en tu terminal y resuelve lo que pida: iniciar sesión, actualizar o confiar en la carpeta.
- **Después de actualizar, los CLI dejaron de funcionar.** Revisa que el plugin instalado sea `orchestra@orchestra-hub` y no `orchestra@orchestra`.

## Actualizar

```
/plugin marketplace update orchestra-hub
```

```
/plugin update orchestra@orchestra-hub
```

## Para quien mantiene el fork: traer cambios

Este repo parte de orchestra-windows. Los cambios para Windows y los del original llegan a través de él:

```powershell
git remote add windows-fork https://github.com/luisflorest/orchestra-windows.git
```

```powershell
git fetch windows-fork; git merge windows-fork/main
```

El commit de orchestra-windows que quitó el Hub (`cf13156`) no se debe traer: al mezclar, conserva `hooks/hub.ts` y su integración.

Antes de publicar, revisa los conflictos en `hooks/register.tsx` y busca llamadas nuevas a `/bin/zsh` con `git grep -n "/bin/zsh" hooks/register.tsx`. Cada una necesita su rama para Windows, como `cliArgv` o `readHomeFile`. Luego sube la versión en `.claude-plugin/plugin.json` (por ejemplo `0.16.2-hub.2`). Si no la subes, `/plugin update` no ve el cambio.
