# Parqués Distribuido

Juego multijugador distribuido de **Parqués Colombiano** (2 a 4 participantes entre humanos y Bots) con arquitectura cliente-servidor sobre **WebSockets** y sincronización de relojes (**algoritmo de Berkeley**).

- **Backend (`backend/`)**: Servidor autoritativo multihilo en Python (`socket` TCP + `websockets`), motor de reglas determinista sobre grafo dirigido de 101 nodos, recomendador heurístico de jugadas, Bots autónomos y persistencia en SQLite.
- **Frontend (`frontend/`)**: Cliente web en React 19 + TypeScript + Vite con tablero SVG interactivo, controles de dados y temporizador sincronizado, panel de recomendación táctica, bitácora de partida y vista de estadísticas (`StatsModal`).

---

## Estructura del proyecto

```text
parques-distribuido/
├── backend/                     # Servidor WebSocket Python, motor de reglas, IA y SQLite
│   ├── src/
│   │   ├── server.py            # Punto de entrada CLI (ParquesServer)
│   │   ├── config.py            # Configuración y variables PARQUES_*
│   │   ├── domain/              # Grafo del tablero, entidades, reglas y semáforo de turno
│   │   ├── network/             # Framing WebSocket RFC 6455, hilos por cliente y dispatcher
│   │   ├── services/            # Auth, sala global, partidas y estadísticas
│   │   ├── ai/                  # Recomendador heurístico y jugador Bot
│   │   ├── sync/                # Coordinador de sincronización Berkeley
│   │   └── repositories/        # Repositorios en memoria y SQLite
│   └── tests/                   # Pruebas unitarias, de contrato y de integración
├── frontend/                    # Cliente React + TypeScript + Vite
│   ├── src/
│   │   ├── components/          # AuthPanel, LobbyPanel, MatchView, BoardSvg, DiceControls, StatsModal
│   │   ├── contracts/           # Tipos de eventos, layout del tablero y reglas de vista
│   │   ├── services/            # Cliente WebSocket (wsClient) y servidor mock local
│   │   └── state/               # Store y reducer central de estado
│   └── tests/                   # Pruebas unitarias y de componentes con Vitest
├── docs/                        # Documentación de reglas, contratos y enunciado
└── specs/                       # Especificación ERS, esquema JSON de eventos y guías
```

---

## Prerrequisitos

- **Python** `>= 3.11`
- **Node.js** `>= 20` y **npm**

---

## 1. Iniciar el Backend

Desde la carpeta `backend/`:

### Windows (PowerShell)

```powershell
cd backend
python -m venv .venv
.venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
python -m src.server --host 0.0.0.0 --port 8765 --db-path ./parques.db
```

### Linux / macOS

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements-dev.txt
python -m src.server --host 0.0.0.0 --port 8765 --db-path ./parques.db
```

El servidor quedará escuchando por defecto en `ws://localhost:8765` (o en la IP local de tu máquina para jugar desde otros equipos en la misma red).

#### Opciones y variables de entorno del backend
- `--host` / `PARQUES_HOST` (por defecto `0.0.0.0`)
- `--port` / `PARQUES_PORT` o `PORT` (por defecto `8765`)
- `--db-path` / `PARQUES_DB_PATH` (por defecto `parques.db`)
- `--static-dir` / `PARQUES_STATIC_DIR` (por defecto autodetecta `frontend/dist` si existe; usa `--no-static` para deshabilitarlo)
- `PARQUES_TURN_TIMEOUT_SECONDS` (por defecto `60`)
- `PARQUES_BERKELEY_TIMEOUT_MS` (por defecto `1500`)
- `PARQUES_BERKELEY_MAX_SKEW_MS` (por defecto `5000`)

---

## 1.5. Modo Monolito y Despliegue en Nube (Railway / VPS)

Una vez compilado el frontend (`cd frontend && npm run build`), el servidor Python sirve en el mismo puerto la aplicación web (`/`), el endpoint de salud (`/healthz`) y las conexiones WebSocket (`/ws`), detectando automáticamente `ws://` o `wss://` según el protocolo de la página:

```bash
cd frontend && npm ci && npm run build
cd ../backend && python3 -m src.server --host 0.0.0.0 --port 8765 --db-path ./parques.db
```

El proyecto incluye un `Dockerfile` multi-etapa en la raíz pensado para despliegue directo como monolito en **Railway** (o cualquier plataforma compatible):
- Compila `frontend/dist` con Node 22 y ejecuta `python -m src.server` leyendo `PORT`.
- Expone el healthcheck HTTP `GET /healthz`.
- Configura `PARQUES_DB_PATH=/data/parques.db` para persistir SQLite montando un volumen en `/data`.

---

## 2. Iniciar el Frontend

En otra terminal, desde la carpeta `frontend/`:

```powershell
cd frontend
npm install
```

### Modo conectado al backend real

Si aún no existe `frontend/.env.development`, créalo con la URL del servidor WebSocket:

```env
VITE_WS_URL=ws://localhost:8765
```

Luego inicia el servidor de desarrollo de Vite:

```powershell
npm run dev
```

O pasando la variable directamente desde la terminal sin archivo `.env`:

- **PowerShell**:
  ```powershell
  $env:VITE_WS_URL="ws://localhost:8765"; npm run dev
  ```
- **Bash (Linux / macOS)**:
  ```bash
  VITE_WS_URL=ws://localhost:8765 npm run dev
  ```

La aplicación web quedará disponible en `http://localhost:5173`. Si conectas clientes desde otros equipos en la red local, reemplaza `localhost` en `VITE_WS_URL` por la IP del equipo donde corre el backend y ejecuta Vite con `--host` (`npm run dev -- --host`).

### Modo offline / simulado (sin backend)

Para probar la interfaz sin levantar el servidor Python (usando `mockServer` / `BroadcastChannel` entre pestañas):

```powershell
npm run dev:mock
```

---

## 3. Pruebas y Verificación

### Backend

```powershell
cd backend
pytest -v
```

### Frontend

```powershell
cd frontend
npm run typecheck
npm test
npm run build
```
