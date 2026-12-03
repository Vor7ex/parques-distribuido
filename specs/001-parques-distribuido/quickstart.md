# Quickstart & Validation Guide: Sistema de Parqués Distribuido

**Feature**: `001-parques-distribuido` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md) | **Contracts**: [contracts/events-protocol.md](contracts/events-protocol.md) | **Data Model**: [data-model.md](data-model.md)

## 1. Prerrequisitos de Entorno (`RNF-03`)

- **Backend**: Python `>= 3.11` (verificado localmente en `Python 3.14.10`) + `pytest` para pruebas automatizadas.
- **Frontend**: Node.js `>= 20` y `npm` (verificados `v24.13.1` / `11.10.1`).
- **Puertos locales por defecto**:
  - Servidor Python WebSocket/TCP: `0.0.0.0:8765`
  - Cliente React (Vite dev server): `http://localhost:5173`

## 2. Arranque para Desarrollo y Pruebas Manuales

*(Los archivos de código bajo `backend/` y `frontend/` se crean en la fase de implementación tras `/speckit-tasks`).*

### 2.1. Backend Python

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate  # En Windows PowerShell: .venv\Scripts\Activate.ps1
pip install -r requirements-dev.txt
python -m src.server --host 0.0.0.0 --port 8765 --db-path ./parques.db
```

### 2.2. Frontend React

```bash
cd frontend
npm install
VITE_WS_URL=ws://localhost:8765 npm run dev
```

*(Para pruebas en múltiples máquinas de red local, sustituye `localhost` por la IP del host donde corre el servidor Python).*

### 2.3. Modo Monolito (Un solo puerto HTTP + WebSocket)

Si compilas primero el frontend (`cd frontend && npm run build`) sin `VITE_WS_URL`, el bundle detecta automáticamente el mismo origen (`ws://` o `wss://` en `/ws`) y `ParquesServer` sirve `frontend/dist` + `/healthz` + `/ws` en el mismo puerto (`--static-dir` o autodetectado; soporta `PORT` en plataformas cloud y `Dockerfile` multi-etapa en la raíz).

## 3. Comandos de Verificación Automatizada

```bash
# Backend: pruebas unitarias del grafo, reglas, Berkeley, concurrencia y contratos
cd backend && pytest -v

# Frontend: pruebas de componentes React, SVG de tablero y contratos de eventos
cd frontend && npm test
```

## 4. Escenarios de Validación End-to-End

Cada escenario valida el flujo completo usando los eventos definidos en [contracts/events-protocol.md](contracts/events-protocol.md) y los nodos de [data-model.md](data-model.md):

1. **Registro, Autenticación y Sala Única (`US1`, `RF-01`, `RF-02`, `RNF-01`)**
   - Abrir 3 pestañas del navegador en `http://localhost:5173`.
   - Registrar e iniciar sesión con `jugador1`, `jugador2` y `jugador3`.
   - Verificar que `auth.authenticated` llega por `unicast` con `session_token` y que errores como contraseña errónea llegan solo al solicitante vía `server.error` (`unicast`).
   - Verificar que las contraseñas en `parques.db` no están en texto claro (`pbkdf2_hmac` + salt).
   - `jugador1` (anfitrión) y `jugador2` eligen colores distintos (`RED`, `YELLOW`), `jugador1` agrega un Bot (`BLUE`) e inicia partida (`room.start_match`); al intentar unirse `jugador3`, recibe `server.error` (`ROOM_LOCKED`, `unicast`).

2. **Sincronización Berkeley, Semaforización y Límite de 60s (`US2`, `RF-03`, `RF-04`, `FR-004`)**
   - Al pulsar iniciar partida, verificar el intercambio `time.sync_request` / `time.sync_client_time` / `time.sync_adjustment` (`unicast`) previo a `match.started`.
   - Completar `match.roll_initial` (incluyendo empate simulado) y confirmar rotación hacia la derecha (`RED → YELLOW → BLUE`).
   - Intentar enviar `match.roll_dice` desde el cliente fuera de turno: el servidor responde `NOT_YOUR_TURN` (`unicast`) sin modificar el turno.
   - Dejar vencer el contador de 60 segundos sin acción en turno humano: verificar `match.turn_changed` (`broadcast`, `reason: "TIMEOUT"`) sin movimientos automáticos.

3. **Reglas de Cárcel, Grafo 68+28, Capturas y Recomendador (`US2`, `US4`, `RF-05`–`RF-08`, `RF-11`, `RR-02`)**
   - Con 4 fichas en cárcel (`JAIL_<COLOR>`), verificar hasta 3 intentos y salida simultánea de las 4 fichas a `SALIDA` al sacar pares.
   - Verificar con 1–2 fichas en cárcel la elección entre `EXIT_ALL` y `EXIT_ONE_AND_MOVE`.
   - Mover una ficha sumando dos dados pasando sobre una ficha rival intermedia: confirmar que NO captura en el paso intermedio y SÍ captura únicamente si cae en casilla `ORDINARY` final (enviando todas las rivales presentes allí a su `JAIL_<COLOR>`), respetando inmunidad en `SALIDA`, `SEGURO` y `HOME_<COLOR>_*`.
   - Comprobar que tras `match.dice_rolled` llega `match.move_recommendation` (`unicast`) al jugador activo con justificación textual legible y que `match.board_updated` llega a toda la sala en `<= 500 ms`.

4. **Turno Autónomo de Bot (`US4`, `RF-12`)**
   - Al llegar el turno al Bot (`BLUE`), confirmar que el servidor lanza dados y emite `match.dice_rolled` y `match.board_updated` (`broadcast`) con jugada legal y aviso legible sin requerir chat libre.

5. **Desconexión Abrupta sin Deadlock (`US3`, `RF-09`, `RNF-02`)**
   - Cerrar abruptamente la pestaña del jugador que posee el turno activo.
   - Verificar en menos de 5 segundos que llega `match.player_disconnected` (`broadcast`), sus fichas desaparecen del tablero, el turno avanza al siguiente participante activo sin bloquear el servidor, y si solo queda 1 jugador activo se emite `match.finished` (`DEFAULT_DISCONNECT`).

6. **Victoria, Estadísticas y Probabilidad (`US2`, `US5`, `RF-10`, `RF-13`)**
   - Llevar 4 fichas de un jugador hasta `META` (`steps_from_salida = 71`, o coronar por 3 pares consecutivos).
   - Confirmar `match.finished` (`broadcast`, `room_unlocked: true`), desbloqueo de la sala para nueva partida y consulta `stats.query` → `stats.response` (`unicast`) mostrando historial reciente, leaderboard actualizado y probabilidad histórica de victoria.
