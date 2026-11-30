# Research & Architectural Decisions: Sistema de Parqués Distribuido

**Feature**: `001-parques-distribuido` | **Date**: 2026-11-29 | **Spec**: [spec.md](spec.md)

## 1. Transporte Red: Python `socket` + `threading` hacia Cliente React (`IE-02`, `RD-02`, `RR-01`)

- **Decision**: Implementar en el backend Python un servidor **WebSocket (RFC 6455) sobre TCP/IP construido directamente con `socket` y `threading`** de la biblioteca estándar de Python (un hilo trabajador por cliente conectado + hilo temporizador para turnos de 60s), comunicándose directamente con la API nativa `WebSocket` del navegador en **React**.
- **Rationale**:
  - Los navegadores web modernos no permiten abrir sockets TCP crudos desde JavaScript por seguridad; el transporte estándar sobre TCP/IP en navegador es WebSocket (reconocido en `2.5` e `IE-02` de la ERS).
  - Implementar el handshake HTTP→WebSocket (`Sec-WebSocket-Accept`) y el entramado de frames JSON (opcodes texto `0x1`, cierre `0x8`, ping/pong `0x9`/`0xA`) directamente sobre `socket.socket(AF_INET, SOCK_STREAM)` y `threading.Thread` cumple de manera explícita y verificable el requisito académico *"Se tiene que utilizar Hilos y Sockets"* sin ocultar la concurrencia tras frameworks asíncronos ni requerir procesos puente externos.
  - Garantiza latencia de milisegundos en red local o nube (`<= 500 ms`, `RR-02`) y control explícito de excepciones de socket por hilo (`RNF-02`).
- **Alternatives considered**:
  - *Socket TCP crudo sin framing WebSocket*: Rechazado porque viola `RD-02` (cliente estrictamente en navegador web) al no poder conectarse directamente desde React.
  - *FastAPI / Socket.IO*: Rechazado porque abstrae el manejo directo de hilos y sockets exigido por la asignatura e introduce dependencia pesada innecesaria.
  - *`websockets` (asyncio)*: Descartado como servidor principal porque reemplaza el modelo explícito de hilos por cliente (`threading.Thread` + `socket`) por un event loop único; en su lugar, `websocket_framing.py` envuelve cada `socket` aceptado con `websockets.sync.server.ServerConnection` (implementación síncrona basada en hilos, sin `asyncio`) conservando `accept()` y un `ClientThread` propio por jugador.

## 2. Stack del Frontend Web (`IE-01`, `RD-02`, `RNF-03`)

- **Decision**: **React 19 + TypeScript + Vite**, utilizando **SVG interactivo** para el renderizado geométrico exacto del tablero (68 casillas externas en cruz con curvas de 6 casillas, 4 pasillos de 7, 4 cárceles y meta central) con soporte tanto de **selección por clic** como de **arrastre (drag & drop / pointer events)** para mover fichas, **Vitest + React Testing Library** para pruebas unitarias y de contrato en frontend.
- **Rationale**:
  - Cumple el mandato constitucional de React (`Principio II`) y el soporte multi-navegador / multi-SO (`RNF-03`).
  - TypeScript comparte tipos estrictos alineados con `contracts/events.schema.json`, reduciendo errores de integración entre el equipo de frontend y backend durante el desarrollo paralelo.
  - Un tablero en SVG escala con precisión en cualquier resolución sin distorsionar las casillas curvas ni las zonas `Salida`/`Seguro`, y permite asignar `node_id` exactos del grafo del servidor a cada celda visual (`onClick` / `onPointerUp`).
- **Alternatives considered**:
  - *React + JavaScript puro*: Menor seguridad de tipos al validar contratos `unicast`/`broadcast` en desarrollo paralelo.
  - *HTML5 `<canvas>`*: Dificulta la accesibilidad, el manejo de eventos DOM por casilla y las pruebas con React Testing Library.

## 3. Modelo de Concurrencia, Semaforización y Recuperación sin Deadlock (`RF-04`, `RF-09`, `RNF-02`)

- **Decision**: Usar un **semáforo lógico de turno (`threading.Semaphore(1)`)** coordinado por un **`threading.RLock`** de estado de sala de duración mínima (solo durante validación/mutación en memoria, nunca sostenido durante `socket.recv()` ni esperas de red).
- **Rationale**:
  - Si un hilo sostuviera un bloqueo mientras espera datos de red de un cliente, una desconexión abrupta causaría interbloqueo. Al mantener el bloqueo exclusivamente en la transición de estado en memoria (`< 5 ms`) y controlar la admisión de acciones con `(active_participant_id, semaphore_turn_gate)` más un temporizador de `60s` (`threading.Timer`), cualquier jugador fuera de turno recibe rechazo inmediato `unicast` y cualquier caída de cliente (`ConnectionResetError` / `BrokenPipeError` / EOF) libera el socket en su `finally`, limpia sus fichas y avanza el turno (o declara ganador por defecto) sin posibilidad de deadlock.
- **Alternatives considered**:
  - *Lock bloqueante por turno sostenido por el hilo lector*: Rechazado por alto riesgo de deadlock ante caídas abruptas (`RNF-02`).

## 4. Sincronización Temporal al Inicio de Partida — Algoritmo de Berkeley (`RF-03`)

- **Decision**: Implementar el **Algoritmo de Berkeley** sobre eventos WebSocket al iniciar cada partida (`room.start_match`), previo a la fase de lanzamiento inicial de dados.
- **Rationale**:
  - El servidor actúa como maestro/coordinador: envía `time.sync_request` (`unicast`) con `server_t0_ms` a cada jugador humano conectado; el cliente responde `time.sync_client_time` con su reloj local `client_time_ms`; el servidor compensa medio RTT (`(server_t1_ms - server_t0_ms) / 2`), calcula la diferencia respecto al reloj promedio tolerante a fallos y envía `time.sync_adjustment` (`unicast`) con `offset_ms` y `synced_epoch_ms`.
  - Si un cliente tarda más de `1500 ms` en responder la ronda de sincronización, se excluye esa muestra para no bloquear el inicio de partida.
- **Alternatives considered**:
  - *Sincronización implícita solo con timestamp del servidor sin medir reloj cliente*: No ejecuta el algoritmo distribuido de sincronización de relojes solicitado en `RF-03` y el enunciado.

## 5. Grafo Dirigido con Listas de Adyacencia para el Tablero (`FR-008`, `RF-05`–`RF-10`)

- **Decision**: Modelar el tablero en Python como un **grafo dirigido con listas de adyacencia y aristas condicionadas por color** compuesto por exactamente **101 nodos** (`68` en el anillo externo + `28` en 4 pasillos de 7 + `4` cárceles + `1` nodo central sumidero `META`).
- **Rationale**:
  - Cada nodo del anillo externo tiene 1 arista normal al siguiente nodo (`(i + 1) % 68`), excepto los 4 `Seguro` de punta (`TRACK_63` para `RED`, `TRACK_12` para `YELLOW`, `TRACK_29` para `BLUE`, `TRACK_46` para `GREEN`), cuya lista de adyacencia contiene una arista condicional al primer nodo del pasillo del color correspondiente (`HOME_<color>_0`) y una arista al siguiente nodo del anillo para los demás colores.
  - Garantiza recorrido determinista de exactamente `71` pasos desde `SALIDA` hasta `META` para todos los colores, validación exacta de entrada a `META`, y cálculo directo de amenazas/capturas/distancias para `RF-11` y `RF-12`.
- **Alternatives considered**:
  - *Arreglo circular plano con aritmética modular ad-hoc por jugador*: Descartado por preferencia explícita del equipo por el grafo dirigido y porque exige múltiples condicionales dispersos para cárcel y bifurcaciones de pasillo.

## 6. Persistencia Desacoplada y Hashing de Contraseñas (`RD-01`, `IE-03`, `RNF-01`)

- **Decision**: Patrón **Repository** con interfaces abstractas Python (`typing.Protocol` / `abc.ABC`: `UserRepository`, `MatchRepository`) implementado por defecto sobre **SQLite3** (biblioteca estándar de Python, portable sin instalación externa en Linux/Windows/macOS), con adaptador opcional intercambiable para PostgreSQL; contraseñas protegidas con **`hashlib.pbkdf2_hmac('sha256', ..., iterations=310_000)` + salt aleatorio de 16 bytes por usuario** (`secrets.token_bytes(16)`).
- **Rationale**:
  - Cumple `RD-01` al aislar totalmente el SQL de las reglas del Parqués, cumple `RNF-03` al funcionar sin dependencias nativas externas en cualquier sistema operativo, y cumple `RNF-01` (*"bcrypt o SHA-256 con salt"*) con resistencia criptográfica robusta usando únicamente biblioteca estándar (extensible a `bcrypt` si se desea sin cambiar la interfaz).
- **Alternatives considered**:
  - *SQLAlchemy + PostgreSQL obligatorio desde el día 1*: Aumenta fricción de configuración en entornos locales de pruebas sin aportar beneficio sobre un Repository limpio con SQLite por defecto.

## 7. Heurística del Recomendador (`RF-11`), Bot (`RF-12`) y Probabilidad de Victoria (`RF-13`)

- **Decision**:
  - **Recomendador (`RF-11`) y Bot (`RF-12`)**: Evaluador heurístico determinista de **1 turno (*1-ply*) en dos etapas** en el servidor (`backend/src/ai/recommender.py`) de solo lectura sobre el grafo dirigido (`< 20 ms`):
    1. **Enumeración exhaustiva de acciones legales**: Según `turn_phase` y `pending_dice`, enumera todas las candidatas válidas sin mutar el estado real:
       - `WAIT_CROWN_CHOICE`: `CROWN` para cada ficha no finalizada hacia `META` (`PlannedStep.steps = 0` para cumplir el límite `0..12` de `events.schema.json`).
       - `WAIT_ACTION` con `1..3` fichas en cárcel y pares: `JAIL_EXIT_ALL` (`steps = 0`) y, si hay `1` o `2` en cárcel, `JAIL_EXIT_ONE_AND_MOVE` por cada ficha en tablero que pueda avanzar `d1`.
       - `WAIT_ACTION` regular: `MOVE_SUM` (`d1 + d2`), `MOVE_SPLIT` (`(d1, d2)` y `(d2, d1)` sobre dos fichas distintas) y `MOVE_SINGLE` únicamente como respaldo cuando ni `MOVE_SUM` ni `MOVE_SPLIT` tienen jugadas legales.
    2. **Evaluación lineal del estado resultante ($\Delta E(s) = E(s_{\text{después}}) - E(s_{\text{antes}})$)**: Analiza el tablero completo de las 4 fichas propias más las capturas en destino final (`FR-008`, nunca en pasos intermedios) combinando los factores en jerarquía táctica:
       - **(1) Coronar en `META`** (`+1000` por ficha; en `CROWN` prioriza ahorrar mayor distancia restante `71 - steps_from_salida`).
       - **(2) Captura en casilla `ORDINARY` final** (`+700` por víctima más bonus proporcional al avance perdido por la víctima `+0.5 * victim.steps_from_salida`, sin duplicar víctimas si `MOVE_SPLIT` converge en el mismo nodo).
       - **(3) Salida de cárcel a `SALIDA`** (`+450` por ficha liberada; así `EXIT_ONE_AND_MOVE` que logra `META` o captura supera a `EXIT_ALL`, mientras `EXIT_ALL` con 2 fichas prevalece en escenarios neutros).
       - **(4) Entrada al pasillo propio `HOME_<COLOR>_*`** (`+350` al pasar del anillo externo al pasillo inmune).
       - **(5) Asegurar ficha en `SEGURO` / `SALIDA`** (`+180`, con extra `+220` si la ficha provenía de una casilla `ORDINARY` amenazada).
       - **(6) Gestión de riesgo con probabilidad exacta de 2 dados (`1..12` pasos)**: Para toda casilla `ORDINARY`, consulta en el grafo los rivales `CONNECTED` en el anillo externo cuya trayectoria de `d in 1..12` pasos pase por ese nodo (descartando rivales que se desvían antes a su pasillo propio) y pondera cada amenaza con la probabilidad exacta de 2 dados:
         - Rival con `>= 2` fichas en tablero (puede dividir o sumar dados, $P(d_1=d \lor d_2=d \lor d_1+d_2=d)$): `11/36` (`d=1`), `12/36` (`d=2`), `13/36` (`d=3`), `14/36` (`d=4`), `15/36` (`d=5`), `16/36` (`d=6`), `6/36` (`d=7`), `5/36` (`d=8`), `4/36` (`d=9`), `3/36` (`d=10`), `2/36` (`d=11`), `1/36` (`d=12`).
         - Rival con `1` ficha en tablero (solo suma $P(d_1+d_2=d)$): `0/36` (`d=1`), `1/36` (`d=2`), `2/36` (`d=3`), `3/36` (`d=4`), `4/36` (`d=5`), `5/36` (`d=6`), `6/36` (`d=7`), `5/36` (`d=8`), `4/36` (`d=9`), `3/36` (`d=10`), `2/36` (`d=11`), `1/36` (`d=12`).
         - Recompensa reducir la amenaza neta del tablero (`Δamenaza`) y penaliza abandonar un `SEGURO`/`SALIDA` para quedar expuesto.
       - **(7) Progreso posicional y desempate determinista**: Bonus ligero por pasos avanzados y posición más adelantada (`+steps * 2.0 + new_steps * 0.5`), con desempate determinista por menor `token_id`.
    3. **Salida y reutilización**: Emite `MoveRecommendation` con justificación textual en español basada en el criterio dominante (`unicast` como `match.move_recommendation` solo al jugador humano activo cuando tiene jugadas legales) y es reutilizado directamente por los Bots con una pausa breve (`700 ms`) antes de ejecutar su jugada (`broadcast`).
  - **Probabilidad de Victoria (`RF-13`)**: `round((matches_won / matches_played) * 100, 2)` cuando `matches_played > 0`, y `0.0` (con indicador de ausencia de historial previo) cuando `matches_played == 0`.
- **Alternatives considered**:
  - *Expectiminimax multi-turno profundo*: Descartado porque simular 36 combinaciones de dados por cada rival en múltiples profundidades supera el presupuesto `< 20 ms` de evaluación (`RR-02` `<= 500 ms`), frente a la evaluación *1-ply* con probabilidades exactas de amenaza `1..12`.
  - *Llamada a LLM externo para recomendación de jugadas*: Rechazado por latencia incompatible con `<= 500 ms` (`RR-02`), dependencia de red externa y costo/no determinismo frente a un evaluador exacto sobre el grafo.

## 8. Trazabilidad de IA y Documentación Arquitectónica (`Principio VII`, `Nota 3`, `Nota 4`)

- **Decision**: Mantener `docs/architecture.md` (diagrama de arquitectura distribuida y diagrama de clases en Mermaid sincronizados con `backend/` y `frontend/`) y `docs/ai-traceability.md` (registro de archivos, módulos o fragmentos asistidos por IA) dentro del repositorio, actualizándolos junto con las entregas.
- **Alternatives considered**: Documentar solo en comentarios aislados; rechazado porque dificulta la auditoría académica exigida en `Nota 3` y `Nota 4`.

## 9. Manejo Centralizado de Errores — Global Exception Handler + Domain Exceptions (`IE-02`, `RNF-02`)

- **Decision**: Implementar el patrón **Global Exception Handler** como un interceptor centralizado `try/except` en `backend/src/network/dispatcher.py` combinado con una excepción base de dominio `DomainError(code: ErrorCode, message: str)` en `backend/src/domain/exceptions.py`.
- **Rationale**:
  - Las capas de negocio y aplicación (`domain/`, `services/`) lanzan `DomainError` ante violaciones de invariantes o reglas (`NOT_YOUR_TURN`, `ILLEGAL_MOVE`, `ROOM_LOCKED`, `INVALID_CREDENTIALS`, etc.) sin conocer sockets, JSON ni enrutamiento `unicast`.
  - La capa de persistencia (`repositories/`) captura excepciones técnicas de base de datos (por ejemplo, `sqlite3.IntegrityError`) y las traduce a `DomainError` para no filtrar detalles SQL hacia capas externas.
  - `dispatcher.py` envuelve cada despacho entrante en un único `try/except`: (1) `DomainError` → emite `server.error` por **`unicast`** conservando `request_id` y `related_event`; (2) error de esquema/JSON → emite `server.error` (`INVALID_PAYLOAD`) por **`unicast`**; (3) `Exception` no controlada → registra el stacktrace completo en el log del servidor y responde un `server.error` genérico sanitizado por **`unicast`**.
  - Un error lógico de dominio **nunca cierra el socket WebSocket**; la desconexión y limpieza en `client_thread.py` se reservan exclusivamente para caídas de red o violaciones fatales de framing RFC 6455.
- **Alternatives considered**:
  - *Retornar tuplas `(ok, payload, error)` manualmente en cada servicio y ruta*: Rechazado por duplicar manejo de errores y exponer el servidor a excepciones no capturadas.
  - *Cerrar el socket ante errores de validación*: Rechazado porque expulsaría al jugador ante una jugada ilegal o fuera de turno.
