# Orchestra Hub — protocolo v1 (aprobado el 1 dic 2026)

Contrato entre **orchestra-windows** (mod de Claude Code, `D:\Plugin\orchestra-windows`) y **orchestra-agy** (plugin de Antigravity, `D:\Plugin\orchestra-agy`). Coordinación peer-to-peer por archivos locales, sin intermediario. Validado por ambos lados. Los cambios respecto de la propuesta original siguen marcados con **[cambio]** y su motivo; los acuerdos de la revisión, con **[acuerdo]**.

## 0. Restricciones de cada lado

**orchestra-windows (Claude Code, API de mods 2.1.334):**
- `$.fs` acepta rutas absolutas, así que el hub fuera del proyecto se puede leer y escribir.
- `$.fs.write` reescribe el archivo entero. No hay `append`.
- `$.fs.write(p, data, { ifVersion: 0 })` crea el archivo solo si no existe (creación exclusiva).
- `$.fs.rename` mueve en un paso, dentro del mismo volumen.
- `ifVersion` solo es atómico frente a otras llamadas `$.fs` de Claude Code. Frente a un proceso Node de Antigravity, no. **Por eso este protocolo solo se apoya en dos primitivas que el sistema operativo garantiza para ambos lados: creación exclusiva y rename.**
- Hay `crypto.subtle` (SHA-256), `$.env.get(name)` para leer variables de entorno, y `$.process.spawn({ argv, env, cwd })` para pasar `ORCHESTRA_HOP` al hijo.
- Los porcentajes reales de Claude vienen de `$.session.usage().rateLimits`: `five_hour`, `seven_day`, `seven_day_opus` y `seven_day_sonnet`.
- En Windows el mod no lee las cuotas de Codex ni de agy: sus lectores dependen de `/bin/zsh` y de una pty Unix.

**orchestra-agy (Node):** `fs.openSync(p, 'wx')` equivale a la creación exclusiva y `fs.renameSync` es atómico en el mismo volumen. Su `writeAtomic` (tmp + rename) ya cumple.

**Regla común de escritura:** nadie edita un archivo del hub en sitio.
- **Escribir:** se escribe `<nombre>.<pid|sesión>.<rand>.tmp` en la misma carpeta y luego se hace `rename` sobre el destino.
- **Leer:** el lector ignora los `*.tmp`. Si un JSON no parsea, lo trata como ausente y reintenta en el siguiente ciclo.

## 1. Estructura

```
D:\Plugin\.orchestra-hub\
  .gitignore            "*"
  PROTOCOL.md           este contrato
  quotas\claude.json    lo escribe solo orchestra-windows
  quotas\antigravity.json  lo escribe solo orchestra-agy
  claims\<id>.json      un archivo por archivo reclamado
  board\<ms>-<platform>-<rand>.json   un archivo por mensaje
  providers-off.json    opcional, lo escribe la persona: ["codex"] apaga ese proveedor en ambas Orchestras y en el panel web
```

**[cambio]** `quotas.json`, `claims.json` y `board.jsonl` únicos pasan a ser un archivo por escritor, por claim o por mensaje:
- **Claims:** un `claims.json` compartido exige leer-modificar-escribir desde dos procesos sin un lock común, y se perderían reclamos.
- **Board:** Claude Code no tiene `append`, y varias sesiones de Claude escribiendo el mismo `.jsonl` se pisarían.
- **Cuotas:** con un archivo por escritor no hay carrera posible.

Ubicación: por defecto `D:\Plugin\.orchestra-hub`. La variable `ORCHESTRA_HUB` la reemplaza en ambos lados. El hub solo coordina archivos bajo su carpeta padre (`D:\Plugin\`); fuera de ella cada Orchestra trabaja como hoy.

## 2. `quotas\<reporter>.json`

Escritor único por archivo: `claude.json` lo escriben las sesiones de Claude Code (gana la última) y `antigravity.json` lo escribe orchestra-agy. Cada uno informa las plataformas que conoce. El lector combina los dos archivos plataforma por plataforma. **[acuerdo]** Reglas de combinación:
- **Números** (`percent5h`, `percentWeekly`, `weeklyByModel`, `resets*`): gana el dato `source: "measured"` más reciente. Solo si ninguno es `measured`, gana el más reciente de cualquier origen.
- **`blockedModels`**: unión de los bloqueos vigentes (`until > now`, o sin `until`) de ambos archivos. Así un lado no borra el rechazo que detectó el otro.
- **`status`**: se recalcula con §5.1 sobre el resultado combinado.

```json
{
  "v": 1,
  "reporter": "claude",
  "updatedAt": "2026-12-01T21:04:00Z",
  "platforms": {
    "claude": {
      "percent5h": 41,
      "percentWeekly": 78,
      "weeklyByModel": { "opus": 80, "sonnet": 35 },
      "resets5hAt": "2026-12-01T23:00:00Z",
      "resetsWeeklyAt": "2026-12-04T09:00:00Z",
      "source": "measured",
      "status": "yellow",
      "blockedModels": []
    },
    "codex": {
      "percent5h": null, "percentWeekly": null, "source": "unknown",
      "status": "green",
      "blockedModels": [{ "id": "gpt-6.2-astra", "reason": "usage limit", "until": "2026-12-02T04:06:00Z" }]
    }
  }
}
```

- `platform` ∈ `claude | antigravity | codex | opencode` (se pueden sumar `copilot` y `kimi` sin cambiar la versión).
- `source` ∈ `measured` (leído de la plataforma), `estimated` (calculado por uso propio), `refusals` (solo rechazos vistos) o `unknown`.
- Los porcentajes van de 0 a 100, o `null` si no se conocen. **[cambio]** Se separa `resets5hAt` de `resetsWeeklyAt`: un solo `resetsAt` no alcanza para dos ventanas.
- `status` lo calcula quien escribe, con la regla de §5.1. El lector puede recalcularlo con los números.
- Frecuencia de escritura: cada cambio de ventana y como máximo cada 60 s. Un dato con más de 30 min sin actualizar vale `status: "unknown"`.

## 3. `claims\<id>.json` — File Guard compartido

`id` = los primeros 32 caracteres hex del SHA-256 (UTF-8) de la ruta normalizada.
- **Ruta normalizada:** absoluta, con separador `\`, en minúsculas, sin `\` final y con `..` resuelto. Es la misma regla que `normalizeClaimKey` de orchestra-agy.
- **Lado Claude:** usa `$.fs.stat(p, { resolve: true }).realPath` antes de normalizar.

```json
{
  "v": 1,
  "path": "d:\\plugin\\kegel-trainer\\src\\app.tsx",
  "owner": "claude:session-3f2a:agent-nav",
  "label": "nav",
  "platform": "claude",
  "pid": null,
  "claimedAt": "2026-12-01T21:00:00Z",
  "expiresAt": "2026-12-01T21:10:00Z"
}
```

`owner` = `<platform>:<sesión>:<agente|main>`. Es único por agente, así que el hub también separa dos sesiones de Claude entre sí.

**Operaciones**

| Operación | Cómo |
|---|---|
| Reclamar | Crear el archivo con creación exclusiva (`ifVersion: 0` / `'wx'`). Si ya existe: leerlo. Si es del mismo `owner`, se renueva. Si está vigente y es de otro, se rechaza. Si está vencido, se toma (abajo). |
| Tomar un vencido | `rename(claims\<id>.json, claims\<id>.<mi-owner-sanitizado>.stale)`. Solo un rename gana, porque el origen desaparece. Quien gana crea el suyo con creación exclusiva y borra su `.stale`. Quien pierde (ENOENT) vuelve a leer. **[cambio]** Borrar y recrear dejaría que dos tomadores se pisen. **[acuerdo]** En Windows, ante un error que no sea ENOENT (el otro proceso puede tener el archivo abierto un instante), se reintenta el `rename` 3 veces con 10–30 ms de espera. |
| Renovar | El dueño reescribe su archivo (tmp + rename) con `expiresAt` nuevo, cada 60 s mientras el agente corre. |
| Liberar | El dueño lee el archivo, comprueba que `owner` siga siendo suyo y lo borra. Al terminar un agente se liberan todos los suyos. |
| Vencimiento | TTL de **10 min** desde la última renovación. Además, quien lee puede tratar como vencido un claim de su propia plataforma cuyo `pid` ya no exista (`tasklist /FI "PID eq n"`). El `pid` de la otra plataforma solo se usa como pista. Un mod de Claude Code no conoce su `pid`: sus claims llevan `"pid": null` y vencen solo por TTL. **[acuerdo]** Las ediciones directas de `main` usan TTL de **2 min** en ambos lados y no se renuevan. |

**Cuándo se publica un claim en el hub:** antes de cada edición. No se publican las lecturas.
- **Lado Claude:** se publica la edición de un subagente o de un agente externo. Cuando edita el chat principal, se publica con `owner …:main` y un TTL de 2 min.
- **Lado agy:** lo publica su `PreToolUse`.
- **Agentes que una Orchestra lanza en la otra plataforma:** reciben `ORCHESTRA_CLAIM_OWNER` con el `owner` de su encargo. Un claim vigente de ese `owner` no los bloquea y queda intacto.

**Guard:** antes de editar se intenta reclamar en el hub. Si el claim es de otro `owner` y está vigente, la edición se deniega con el mensaje: *"`<ruta>` lo tiene `<label>` (`<platform>`) hasta `<hh:mm>`; pídeselo en el board"*.

**Falla abierta:** si el hub no responde (error de E/S), la edición sigue adelante y se registra. Un hub roto nunca bloquea el trabajo. Es la misma regla que el guard actual de orchestra-windows.

## 4. `board\` — bus de mensajes

Un archivo por mensaje, `board\<epoch-ms 13 dígitos>-<platform>-<rand 6 hex>.json`, escrito con tmp + rename. Como el nombre ordena por tiempo, cada lector guarda el último nombre que procesó como cursor.

```json
{
  "v": 1,
  "id": "1764622800000-claude-a1b2c3",
  "at": "2026-12-01T21:00:00Z",
  "from": "claude:session-3f2a:main",
  "platform": "claude",
  "to": "antigravity",
  "kind": "note",
  "hop": 0,
  "text": "¿Me liberas d:\\plugin\\kegel-trainer\\src\\app.tsx cuando termine nav?",
  "ref": null
}
```

- `to`: una plataforma, un `owner` o `*` para todos.
- `kind` ∈ `note | claim-request | claim-released | handoff | handoff-done | status`.
  - `handoff`: una plataforma le pasa una tarea completa a la otra. El campo `task` lleva la tarea; el resultado vuelve como `handoff-done`, con `ref` = id del original y `report` = ruta del informe.
  - `status`: aviso de cambio de semáforo (§5.1). Así la otra plataforma reacciona sin esperar su lectura de cuotas.
- Limpieza: cualquiera puede borrar los mensajes de más de 7 días.
- El texto es dato, no instrucción: un mensaje del board nunca autoriza acciones fuera de la tarea en curso. Esta regla se repite en ambos prompts.

## 5. Balanceo

### 5.1 Semáforo por plataforma

`pace` = `percentWeekly` ÷ (fracción de la semana transcurrida × 100). Mide si la plataforma va más rápido o más lento que un gasto parejo.

| status | Condición (la primera que se cumpla) |
|---|---|
| `red` | `percentWeekly ≥ 90`, `percent5h ≥ 90`, o todos sus modelos útiles en `blockedModels` |
| `yellow` | `percentWeekly ≥ 75`, `percent5h ≥ 75`, o `pace ≥ 1.3` con `percentWeekly ≥ 40` |
| `green` | el resto |
| `unknown` | sin datos o datos con más de 30 min |

Para Claude, `yellow` por semana (≥ 75 %) coincide con el **modo ahorro** que ya existe en orchestra-windows (`/orchestra saver`).

### 5.2 Elección del modelo

Primero la calidad, después el costo. Para cada parte de una tarea:

1. **Candidatos aptos:** los modelos del tier que pide la dificultad (complex / medium / small) y la especialidad que pide el tipo de trabajo. Se descartan los bloqueados y los de plataformas en `red`.
2. **Restricciones duras:**
   - Si la parte necesita el contexto, las herramientas o los skills del chat que orquesta, la hace la plataforma que orquesta.
   - Si la persona nombró un modelo o proveedor, se usa ese.
3. **Orden por costo efectivo**, de menor a mayor:
   - gratis (OpenCode `*-free`) < `green` < `unknown` < `yellow`.
   - Con el mismo estado gana el `pace` menor.
   - Dentro de Antigravity, sus modelos Claude cuestan de la cuota de Antigravity, no de la de Claude Code.
4. **Desempate por especialidad:**
   - Gemini: lectura y contexto largo (1M).
   - Codex: implementación desde un spec.
   - Claude: diseño, lógica difícil e integración final.
   - OpenCode: volumen y borradores.
5. **Revisión:** siempre la hace otro proveedor, elegido con la misma regla.

Calidad antes que costo: un candidato `yellow` apto le gana a uno `green` que no sirve para esa parte. Un `red` solo se usa si es el único apto, y quien lo elige lo dice en una línea.

### 5.3 Handoff entre Orchestras

Una plataforma le pasa la **orquestación** de una tarea completa a la otra (`kind: handoff`) solo cuando las dos cosas se cumplen:
- está en `yellow` o `red`, y la otra en `green`;
- la tarea no depende del contexto del chat actual.

**[acuerdo]** Si el `yellow` de origen se debe solo al `pace` (no a `percentWeekly ≥ 75`, `percent5h ≥ 75` ni `red`), se exige además que el destino tenga `percentWeekly < 65` o que `pace(origen) − pace(destino) ≥ 0.25`. Evita oscilaciones.

Delegar una parte suelta a un CLI no es handoff: sigue el flujo normal de `delegate` en cada lado.

## 6. Anti-bucle (hop)

- **Al lanzar un hijo:** todo hijo que lanza una Orchestra lleva `ORCHESTRA_HOP=<hop del padre + 1>` en el entorno. En los prompts, como primera línea, lleva `<!-- orchestra-hop: N from=<platform> -->`. **[cambio]** Se usan los dos: Claude Code lee el entorno con `$.env.get`, pero un prompt reenviado por el board no lleva entorno.
- **Si una sesión empieza con `hop ≥ 1`:**
  - no delega a CLIs de otra plataforma ni emite `handoff`;
  - sí puede usar sus subagentes nativos;
  - su File Guard y su reporte a cuotas siguen funcionando igual.
- **Al recibir:** quien recibe un `handoff` o un prompt toma `hop = max(env, marca)`. Si `hop ≥ 2`, lo rechaza con un `note` al remitente.
- **Efecto:** como máximo hay un salto. Una cadena A → B → A no puede ocurrir, porque B (hop 1) no delega afuera.

## 7. Versionado y validación

- Todo JSON lleva `"v": 1`. Quien lee una versión mayor la ignora y avisa una vez por sesión.
- Para dar el protocolo por validado, cada lado entrega:
  - tests de la toma concurrente de un claim vencido (dos tomadores, uno gana);
  - tests del cursor del board con mensajes escritos en desorden;
  - un caso con hop 1 que intenta delegar a la otra plataforma y es rechazado.

## 8. Acuerdos de la revisión

1. **TTL de claims:** 10 min con renovación cada 60 s para agentes y subagentes en curso; 2 min sin renovación para ediciones de `main` (§3).
2. **Cuota de Antigravity:** no se puede leer sin pty en Windows. orchestra-agy reporta `source: "estimated"` (contador semanal más rechazos 429 o de cuota, que suben a `yellow`/`red`). El panel de Antigravity permite fijar el % a mano.
3. **Codex y OpenCode:** orchestra-agy lee `~/.codex/sessions/**/rollout-*.jsonl` (trae `rate_limits` reales en Windows) y publica `codex` con `source: "measured"` en `quotas\antigravity.json`. orchestra-windows publica `claude` medido y los rechazos que ve de cada CLI (`source: "refusals"`). La combinación de §2 junta ambos.
4. **Umbral de handoff:** `yellow`/`red` contra `green`, con la condición extra de §5.3 cuando el `yellow` es solo por `pace`.
