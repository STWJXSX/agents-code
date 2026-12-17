# Agents Code

Extensión de VS Code de código abierto que reúne **varias IAs de programación en un único panel**: chat con Markdown, subagentes entre IAs, modos de permisos, *effort*, cola de mensajes, menciones `@` de archivos, comandos `/` e indicador de contexto y cuotas.

## Principio clave: tus suscripciones, no API keys

Agents Code **no llama a APIs de pago por uso ni guarda API keys**. Lanza en local las herramientas oficiales de cada proveedor usando las sesiones que ya tienes iniciadas:

| IA | Herramienta | Cuenta / suscripción |
|---|---|---|
| **Claude** | `claude` (Claude Code) | Suscripción de Claude (Pro / Max) |
| **OpenAI Codex** | `codex` | Plan de ChatGPT |
| **Gemini** | `agy` (Antigravity CLI) | Cuenta de Google |
| **Mistral Vibe** | `vibe-acp` | Cuenta de Mistral |
| **OpenCode** | `opencode` (`opencode acp`) | Proveedor configurado en OpenCode |

## Instalación

### Desde GitHub Releases (recomendado)

1. Descarga el archivo `agents-code.vsix` de la última [Release](https://github.com/STWJXSX/agents-code/releases/latest).
2. Instálalo en VS Code de cualquiera de estas dos formas:
   - **Por terminal:**
     ```sh
     code --install-extension agents-code.vsix
     ```
   - **Desde VS Code:** abre la vista de **Extensions** (`Ctrl+Shift+X`), pulsa el menú `...` arriba a la derecha → **Install from VSIX...** y selecciona `agents-code.vsix`.

### Compilar desde el código fuente

```sh
git clone https://github.com/STWJXSX/agents-code.git
cd agents-code
npm install
npm run build
npm run package
code --install-extension agents-code.vsix --force
```

## Configuración adaptable

La primera vez que abres Agents Code aparece una pantalla de bienvenida para elegir **qué IAs tienes o quieres usar** (detecta automáticamente las que estén instaladas) y, si lo necesitas, indicar rutas personalizadas a sus binarios (`claude`, `codex`, `agy`, `vibe-acp`, `opencode`).

Solo las IAs habilitadas aparecen en el selector del chat, el panel de cuotas, las cuentas y la delegación de subagentes. Puedes cambiar las IAs activas o sus rutas en cualquier momento desde **Settings** (icono de engranaje en el panel) o en los ajustes de VS Code (`agentsCode.*`).

## Funciones principales

- **Cambio de IA sin perder el hilo:** cambia de proveedor desde el selector incluso durante un turno. Si alcanzas un límite de uso, selecciona otra IA disponible y continúa; la primera petición incluye el historial previo y adjuntos compatibles.
- **Subagentes entre IAs:** cualquier IA activa puede delegar tareas a otra en primer o segundo plano con aviso al terminar.
- **Contexto y cuotas:** pulsa el anillo de contexto para ver el uso de contexto y las cuotas de tus IAs activas.
- **Cola, interrupción y edición:** usa **Stop and send** (`Ctrl/Cmd+Enter`) para interrumpir y enviar de inmediato, o edita un mensaje enviado para ramificar la conversación conservando la original en el historial.
- **Cuentas:** abre **Settings → Accounts** para revisar o iniciar sesión en los proveedores compatibles.

## Desarrollo

```sh
npm install
npm run build        # webview (Vite) + host (esbuild)
npm run typecheck    # tsc + svelte-check
npm test             # vitest (host y webview)
npm run package      # genera agents-code.vsix
npm run gen:codex    # regenera tipos de Codex con el binario instalado
```

Pulsa `F5` en VS Code para abrir una ventana de desarrollo con la extensión cargada.

## Licencia

[MIT](LICENSE)
