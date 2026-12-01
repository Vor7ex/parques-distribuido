# Implementation Plan: Sistema de Parqués Distribuido

**Branch**: `001-parques-distribuido` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from [spec.md](spec.md)

## Summary

Implementar un juego de Parqués colombiano distribuido ("muy recargado") bajo arquitectura
Cliente-Servidor desacoplada por eventos: un **backend autoritativo en Python** usando **Hilos y
Sockets TCP/IP (WebSocket RFC 6455)** con semáforo de turnos, sincronización de relojes mediante
**Algoritmo de Berkeley**, un **grafo dirigido con listas de adyacencia** de 101 nodos (`68`
externas + `28` en 4 pasillos + `4` cárceles + `1` `META` central), recomendador heurístico
justificado, Bots autónomos, persistencia desacoplada vía patrón Repository y manejo centralizado
de errores mediante **Global Exception Handler + Domain Exceptions** (`DomainError` → `server.error`
por `unicast`); y un **frontend web en React + TypeScript** que renderiza el tablero SVG
interactivo, envía eventos de carga mínima y procesa respuestas clasificadas explícitamente como
`unicast` y `broadcast`.

## Technical Context

**Language/Version**: Backend Python `>= 3.11` (entorno verificado: `Python 3.14.10`); Frontend React `19` + TypeScript `~5.x` sobre Node.js `>= 20` (`v24.13.1`, `npm 11.10.1`).

**Primary Dependencies**:
- Backend: Biblioteca estándar de Python (`socket`, `threading`, `hashlib`, `secrets`, `json`, `sqlite3`, `uuid`, `time`) sin frameworks web opacos sobre hilos/sockets, junto con `websockets>=15.0` (`ServerConnection` síncrono basado en hilos sobre TCP propio) y `jsonschema>=4.19` para validación de contratos; adaptador opcional `psycopg` si se configura PostgreSQL (`RD-01`).
- Frontend: `react`, `react-dom`, `vite`, `@vitejs/plugin-react`, `typescript`; SVG nativo + Pointer Events para tablero interactivo (selección y arrastre `IE-01`).

**Storage**: `SQLite3` por defecto tras interfaz abstracta Repository (`UserRepository`, `MatchRepository`) intercambiable por `PostgreSQL` u otro motor sin modificar la lógica del juego (`RD-01`, `IE-03`).

**Testing**: `pytest` (unitarias del grafo dirigido, reglas de Parqués, Berkeley, concurrencia/desconexión sin deadlock y validación contra JSON Schema) en `backend/tests/`; `vitest` + `@testing-library/react` + validación de contratos en `frontend/tests/`.

**Target Platform**: Multiplataforma portátil Linux, Windows y macOS (`RNF-03`); navegadores web modernos con soporte estándar WebSocket (`IE-01`, `RD-02`); compatible con red LAN multi-máquina o despliegue en nube.

**Project Type**: Web application desacoplada por eventos (`backend/` Python WebSocket/TCP + `frontend/` React SPA + `docs/` arquitectura y trazabilidad IA).

**Performance Goals**: Validación de jugada y difusión `broadcast` del tablero a los 2–4 clientes conectados en `<= 500 ms` en condiciones normales de red (`RR-02`); latencia de evaluación del recomendador/Bot `< 20 ms` sobre el grafo en memoria.

**Constraints**:
- Cliente exclusivamente web en React (`RD-02`, Principio II); prohibida validación de reglas o RNG de dados en el cliente (`RNF-01`, Principio I).
- Comunicación estricta por eventos JSON sobre Hilos y Sockets (`IE-02`), payload mínimo entrante y respuestas etiquetadas como `unicast` o `broadcast`.
- Límite de 60 segundos por turno humano con paso automático sin jugada automática (`FR-004`).
- Única sala global activa (2–4 participantes humanos/Bots, bloqueo al iniciar) (`RF-02`).
- Trazabilidad obligatoria de asistencia de IA (`Nota 4`, `2.4`) y diagramas de clases/arquitectura (`Nota 3`).

**Scale/Scope**: 1 sala global activa concurrente con 2 a 4 participantes por partida, 101 nodos en el grafo del tablero, soporte multi-usuario persistente para registro, historial, leaderboard y probabilidad de victoria.

## Constitution Check

*GATE: Must pass before Phase 0 research. Re-check after Phase 1 design.*

### Evaluación Pre-Diseño y Post-Diseño (v2.0.0)

| Principio / Restricción                                                | Estado Pre-Phase 0 | Estado Post-Phase 1 | Evidencia en Diseño                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **I. Autoridad Centralizada y Seguridad (NO NEGOCIABLE)**              | PASS               | PASS                | Todo RNG (`secrets.SystemRandom`), grafo, turnos, recomendaciones y Bots residen en `backend/src/`; contraseñas con `pbkdf2_hmac` SHA-256 + salt (`RNF-01`).                                                                         |
| **II. React-Python por Eventos, Hilos, Sockets, Unicast/Broadcast**    | PASS               | PASS                | React + Vite en `frontend/`; servidor `socket` + `threading` RFC 6455 en `backend/src/network/`; contratos en [events-protocol.md](contracts/events-protocol.md) con payload mínimo y `delivery: unicast \| broadcast`; `<= 500 ms`. |
| **III. Sincronización Temporal, Semaforización y Tolerancia a Fallos** | PASS               | PASS                | Algoritmo de Berkeley en `backend/src/sync/berkeley.py`; semáforo lógico de turno + `RLock` corto sin bloquear en `recv()`; limpieza en `finally` de hilo cliente ante caídas (`RNF-02`).                                            |
| **IV. Fidelidad de Reglas y Topología 68+28**                          | PASS               | PASS                | Grafo dirigido de 101 nodos (`68` externas, `4` Salidas, `8` Seguros, `28` pasillos, `4` cárceles → Salida, `1` `META` central) en [data-model.md](data-model.md); reglas exactas de cárcel, capturas finales y timeout 60s.         |
| **V. Desacoplamiento de Persistencia y Portabilidad**                  | PASS               | PASS                | Interfaces Repository en `backend/src/repositories/base.py` con implementación `sqlite_repo.py` portable entre Linux/Windows/macOS (`RD-01`, `RNF-03`).                                                                              |
| **VI. Módulos Esenciales (Recomendador, Bots, Estadísticas)**          | PASS               | PASS                | Evaluador heurístico compartido sobre grafo en `backend/src/ai/` (`RF-11`, `RF-12`); historial, leaderboard y probabilidad en `backend/src/services/stats_service.py` (`RF-13`).                                                     |
| **VII. Trazabilidad de IA y Documentación Técnica (NO NEGOCIABLE)**    | PASS               | PASS                | Archivos dedicados `docs/architecture.md` (diagrama de clases y arquitectura) y `docs/ai-traceability.md` actualizados junto con los módulos.                                                                                        |
| **Contratos Iniciales para Desarrollo Paralelo**                       | PASS               | PASS                | Contratos cerrados en [contracts/events-protocol.md](contracts/events-protocol.md) y [contracts/events.schema.json](contracts/events.schema.json) antes de codificar.                                                                |

## Project Structure

### Documentation (this feature)

```text
specs/001-parques-distribuido/
├── spec.md              # Especificación funcional aclarada y validada
├── plan.md              # Este documento (/speckit-plan)
├── research.md          # Decisiones de arquitectura y justificación (Phase 0)
├── data-model.md        # Grafo dirigido (101 nodos) y entidades (Phase 1)
├── quickstart.md        # Guía de ejecución y validación E2E (Phase 1)
├── contracts/
│   ├── events-protocol.md   # Catálogo de eventos entrantes y unicast/broadcast
│   └── events.schema.json   # Esquema JSON formal para validación paralela
├── checklists/
│   └── requirements.md      # Checklist de calidad de especificación (16/16)
└── tasks.md             # Pendiente para /speckit-tasks
```

### Source Code (repository root)

```text
backend/
├── requirements.txt
├── requirements-dev.txt
├── src/
│   ├── __init__.py
│   ├── server.py                  # Composition Root (create_server), punto de entrada CLI y bucle accept() con hilos
│   ├── config.py                  # Host, puerto, ruta BD, timeout 60s
│   ├── network/
│   │   ├── websocket_framing.py   # Canal JSON sobre socket TCP vía ServerConnection (RFC 6455)
│   │   ├── client_thread.py       # Hilo por cliente, try/except/finally anti-deadlock para caídas de red
│   │   └── dispatcher.py          # Session Guard centralizado (requires_auth=True, current_session), Global Exception Handler y enrutamiento unicast/broadcast
│   ├── domain/
│   │   ├── enums.py               # PlayerColor, RoomStatus, TurnPhase, NodeType, ErrorCode
│   │   ├── exceptions.py          # DomainError(code: ErrorCode, message: str) para invariantes y reglas de negocio
│   │   ├── board_graph.py         # Grafo dirigido de 101 nodos y listas de adyacencia por color
│   │   ├── entities.py            # Token, Participant, GameRoom, MatchRecord
│   │   ├── rules_engine.py        # Reglas deterministas (cárcel, pares, suma/división, capturas, 3 pares, meta)
│   │   └── turn_semaphore.py      # TurnSemaphore + RLock corto + TurnTimer 60s
│   ├── sync/
│   │   └── berkeley.py            # Coordinador de sincronización Berkeley al inicio de partida
│   ├── ai/
│   │   ├── recommender.py         # Evaluador heurístico de mejor jugada + justificación en español (RF-11)
│   │   └── bot_player.py          # Ejecución autónoma de turno Bot y avisos (RF-12)
│   ├── repositories/
│   │   ├── base.py                # Protocol/ABC UserRepository y MatchRepository (RD-01)
│   │   ├── sqlite_repo.py         # Implementación SQLite portable (traduce errores técnicos de BD a DomainError)
│   │   └── memory_repo.py         # Implementación en memoria para pruebas rápidas
│   └── services/
│       ├── auth_service.py        # Registro, login y PBKDF2-SHA256 con salt (RF-01, RNF-01)
│       ├── room_service.py        # Sala única global, anfitrión, colores, Bots y bloqueo (RF-02)
│       ├── match_service.py       # Orquestación de partida, desconexiones y victoria (RF-03..RF-10)
│       └── stats_service.py       # Historial, leaderboard y probabilidad de victoria (RF-13)
└── tests/
    ├── unit/
    │   ├── test_board_graph.py
    │   ├── test_rules_engine.py
    │   ├── test_recommender_bot.py
    │   └── test_auth_stats.py
    ├── integration/
    │   ├── test_websocket_unicast_broadcast.py
    │   ├── test_berkeley_sync.py
    │   └── test_disconnect_concurrency.py
    └── contract/
        └── test_event_schemas.py

frontend/
├── package.json
├── tsconfig.json
├── vite.config.ts
├── index.html
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── contracts/
│   │   ├── events.ts              # Tipos TS alineados 1:1 con events.schema.json
│   │   └── boardLayout.ts         # Coordenadas SVG de los 101 node_id (68+28+4+1)
│   ├── services/
│   │   ├── wsClient.ts            # Cliente WebSocket nativo con emisión de eventos mínimos (activo si VITE_WS_URL está definido)
│   │   └── mockServer.ts          # Simulador local de eventos para desarrollo paralelo (activo si VITE_USE_MOCK=true o sin VITE_WS_URL)
│   ├── state/
│   │   └── gameStore.tsx          # Reductor de eventos unicast/broadcast y reloj sincronizado
│   ├── components/
│   │   ├── AuthPanel.tsx          # Registro / Login
│   │   ├── LobbyPanel.tsx         # Sala única, selector de color, controles anfitrión/Bots
│   │   ├── BoardSvg.tsx           # Tablero SVG 4 colores (clic + drag & drop de fichas)
│   │   ├── DiceControls.tsx       # Botón lanzamiento, contador 60s, opciones de cárcel/coronación
│   │   ├── RecommendationPanel.tsx # Panel privado de jugada recomendada y justificación (RF-11)
│   │   ├── TurnNoticesPanel.tsx   # Avisos visibles de turnos, capturas y jugadas de Bot
│   │   └── StatsModal.tsx         # Historial personal, leaderboard y probabilidad de victoria (RF-13)
│   └── styles/
│       └── app.css
└── tests/
    ├── boardLayout.test.ts
    ├── gameStore.test.ts
    └── contractEvents.test.ts

docs/
├── architecture.md                # Diagramas de arquitectura distribuida y clases (Nota 3)
└── ai-traceability.md             # Registro de código y artefactos asistidos por IA (Nota 4, 2.4)
```

**Structure Decision**: Aplicación web desacoplada en dos proyectos hermanos (`backend/` en Python puro con hilos/sockets y `frontend/` en React + TypeScript) conectados mediante el contrato formal en [contracts/events-protocol.md](contracts/events-protocol.md), permitiendo desarrollo paralelo desde el primer día más `docs/` para cumplir las entregas académicas de arquitectura y trazabilidad IA.

### Convención de Enrutamiento, Session Guard y Composition Root (Backend)

Todo nuevo grupo de eventos en `backend/src/` DEBE seguir esta convención para mantener seguridad uniforme y cero duplicación:
1. **Session Guard centralizado (`dispatcher.py`)**: `EventDispatcher.register_handler(..., requires_auth=True)` exige sesión activa y coincidencia de `socket_id` por defecto (solo `auth.register` y `auth.login` usan `requires_auth=False`). Los handlers protegidos NO deben repetir llamadas manuales a `auth_service.validate_session(...)`; consumen la sesión ya validada mediante `disp.current_session`.
2. **Funciones de enlace (`register_*_handlers`)**: cada bloque funcional expone una función `register_<modulo>_handlers(dispatcher, ...)` que adapta sobres JSON hacia la capa `services/` y decide `send_unicast` vs `send_broadcast`.
3. **Composition Root único (`backend/src/server.py`)**: toda instancia de servicio/repositorio y toda llamada `register_*_handlers(...)` se ensambla explícitamente dentro de `create_server(config)` (reutilizada por `main()` y pruebas E2E).

## Complexity Tracking

Ninguna violación constitucional ni excepción requerida: todos los principios (`I`–`VII`) y restricciones (`RD-01`, `RD-02`, `IE-01`–`IE-03`, `RR-01`, `RR-02`, `RNF-01`–`RNF-03`) se cumplen de forma nativa sin introducir complejidad ajena a los requisitos.
