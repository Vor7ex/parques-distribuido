<!--
Sync Impact Report
- Version change: 1.1.0 -> 2.0.0
- Modified principles:
  - IV. Fidelidad de Reglas del Parqués de Cuatro Jugadores (redefined board topology from 96 outer / 12 Seguros text to exact 68 outer + 28 home-lane = 96 total squares, 8 Seguros, 4 Salidas, 4 jails -> Salida, and 1 shared central meta node; incorporated clarified capture, jail-exit, and 60s turn-timeout rules)
- Updated sections:
  - Core Principles (Principle II aligned with single active global room; Principle IV topology and rules updated; Principle VI aligned with board-action Bot interaction)
  - Restricciones Arquitectónicas y Tecnológicas (updated Precedencia de Fuentes de Requisitos to document board topology resolution over ERS textual count of 12 Seguros)
- Added sections: None
- Removed sections: None
- Follow-up TODOs: None
-->
# Sistema de Parqués Distribuido Constitution

## Core Principles

### I. Autoridad Centralizada del Servidor y Seguridad (NO NEGOCIABLE)

Toda la lógica de dominio y estado autoritativo del juego DEBE ejecutarse exclusivamente en el
servidor Python: gestión del tablero global, máquina de estados de la partida, generación aleatoria
de dados, validación de movimientos, reglas de captura y victoria, control de Bots y cálculo de
recomendaciones. El cliente web NO DEBE validar jugadas ni generar valores de dados; DEBE actuar
únicamente como vista de renderizado y emisor de intenciones del usuario.

El acceso a salas de juego y consultas estadísticas DEBE requerir autenticación previa mediante
usuario único y contraseña (`RF-01`). Las contraseñas DEBEN almacenarse únicamente mediante funciones
de hashing criptográfico con salt (por ejemplo, `bcrypt` o `SHA-256` con salt) y NUNCA en texto
plano (`RNF-01`).

Justificación: Previene adulteraciones desde el navegador y garantiza una única fuente de verdad
entre nodos distribuidos.

### II. Arquitectura React-Python por Eventos (Hilos, Sockets, Unicast y Broadcast)

El servidor backend DEBE implementarse obligatoriamente en lenguaje Python, y el cliente web DEBE
implementarse obligatoriamente en **React** ejecutado en navegador moderno (`RD-02`, `IE-01`). La
atención concurrente de clientes y la comunicación en red DEBEN implementarse mediante Hilos
(Threads) independientes y Sockets sobre TCP/IP (incluyendo transporte estándar WebSockets/Sockets
para navegador) (`IE-02`, `RR-01`).

La comunicación entre frontend React y backend Python DEBE ser exclusivamente desacoplada y
dirigida por **eventos** con la **carga mínima necesaria** por operación: el frontend emite eventos
enviando únicamente los datos estrictamente indispensables para ejecutar la acción solicitada (por
ejemplo, credenciales en autenticación o la intención de acción de un usuario en la sala durante la
partida), mientras el servidor procesa y ejecuta la operación correspondiente.

Toda respuesta emitida por el servidor DEBE clasificarse y enrutarse explícitamente bajo uno de dos
patrones de entrega:
- **Unicast**: mensajes dirigidos exclusivamente a un cliente específico, incluyendo información de
  sesión personal, errores de validación u otras respuestas privadas.
- **Broadcast**: mensajes difundidos a los clientes de la sala o vista compartida para toda
  actualización de estado general (como cambios del tablero, turnos, capturas o estado de sala).

El sistema DEBE operar una única sala global activa a la vez para un mínimo de 2 y un máximo de 4
participantes (humanos o Bots) con color de ficha único, bloqueando el ingreso de nuevos jugadores
desde el inicio de la partida hasta su finalización (`RF-02`, `RF-10`). La validación de cada
jugada y la difusión de actualización del tablero a todos los clientes conectados NO DEBE superar
los 500 ms en condiciones normales de red (`RR-02`).

Justificación: Cumple la concurrencia con hilos y sockets en Python, fija el stack React acordado
por el equipo y desacopla cliente y servidor mediante contratos de eventos verificables para
desarrollo paralelo.

### III. Sincronización Temporal, Semaforización y Tolerancia a Fallos

Al iniciar cada partida, el servidor DEBE ejecutar un protocolo de sincronización temporal con todos
los clientes conectados (como el Algoritmo de Berkeley) para alinear las marcas de tiempo de los
eventos del juego (`RF-03`). El control de turnos DEBE aplicarse mediante exclusión mutua por
semaforización en el servidor, habilitando únicamente el canal de entrada del participante en turno
y bloqueando a los demás clientes (`RF-04`).

Ante la desconexión abrupta o definitiva de un cliente durante una partida activa, el hilo
asignado en el servidor DEBE capturar la excepción de red, liberar los recursos del socket, retirar
las fichas del jugador desconectado del tablero y continuar el ciclo de turnos entre los
participantes restantes (declarando ganador por defecto si solo queda uno activo), evitando que el
servidor se detenga o entre en interbloqueo (deadlock) incluso si el jugador caído poseía el turno
activo (`RF-09`, `RNF-02`).

Justificación: Asegura consistencia temporal, exclusión mutua en turnos distribuidos y continuidad
operativa frente a fallos parciales de clientes.

### IV. Fidelidad de Reglas del Parqués de Cuatro Jugadores

El sistema DEBE modelar exactamente la topología definida para el tablero de Parqués de 2 a 4
jugadores:
- **Anillo externo común (`68` casillas)**: 4 cuadrantes simétricos de 17 casillas cada uno en
  sentido antihorario (`Salida`, 6 casillas ordinarias, `Seguro` lateral, 4 casillas ordinarias,
  `Seguro` de punta conectado al pasillo propio y 4 casillas ordinarias), sumando `4` casillas de
  `Salida`, `8` casillas de `Seguro` y `56` casillas ordinarias.
- **Pasillos de llegada (`28` casillas)**: 4 carriles de `7` casillas de color por jugador que
  completan `96` casillas totales de recorrido (`68 + 28`).
- **Nodos extremos**: `4` cárceles (una por color) conectadas directamente hacia su respectiva
  casilla de `Salida`, y `1` casilla central común de llegada (`meta`) hacia la que convergen los
  4 pasillos.
- **Fichas**: `4` fichas por jugador; el sistema NO DEBE soportar tableros de más de 4 colores
  simultáneos (`1.2`, `1.3`, `IE-01`).

El motor de reglas del servidor DEBE aplicar de forma determinista y verificable: determinación del
primer turno por mayor puntaje de dados con rotación hacia la derecha y límite de 60 segundos por
turno con paso automático al vencer sin acción (`RF-04`); salida de cárcel por pares con 3 intentos
cuando las 4 fichas están en cárcel (salen las 4 y repite turno), salida de hasta 3 cuando hay 3 en
cárcel, y elección entre sacar las disponibles y repetir turno o sacar 1 y mover otra ficha un dado
cuando hay 1 o 2 en cárcel (`RF-05`); movimiento por suma secuencial en una ficha o división exacta
entre dos fichas (`RF-06`); retención de turno con pares y retiro/coronación directa al lograr 3
pares consecutivos (`RF-07`); coexistencia libre sin bloqueos de paso, captura evaluada únicamente
en la casilla de destino final de cada ficha movida (enviando a su cárcel las fichas rivales en
casilla ordinaria) e inmunidad en `Seguro`, `Salida` y pasillo propio (`RF-08`); y victoria al
llevar las 4 fichas propias a la casilla central `meta` (`RF-10`).

Justificación: Garantiza que la representación en el servidor y el tablero visual en React compartan
una topología única sin discrepancias entre la figura de referencia y las reglas acordadas.

### V. Desacoplamiento de Persistencia y Portabilidad

La capa de acceso a datos del servidor Python DEBE diseñarse desacoplada de la lógica de negocio
del juego (por ejemplo, mediante el patrón Repository o un ORM) de modo que cualquier motor de base
de datos relacional o documental (como PostgreSQL o SQLite) pueda utilizarse sin modificar las
reglas del juego (`RD-01`, `IE-03`).

Tanto el servidor Python como el cliente React DEBEN ejecutarse de forma transparente en sistemas
operativos modernos (Linux, Windows y macOS) (`RNF-03`) y permitir tanto despliegue en red local
entre múltiples máquinas como despliegue en la nube con acceso web (`Enunciado` Opción 1 y Opción 2).

Justificación: Evita acoplamiento con motores específicos de almacenamiento o plataforma y habilita
pruebas y despliegues portables.

### VI. Módulos Esenciales de Inteligencia, Bots y Estadísticas

El sistema DEBE incluir con carácter esencial los tres módulos de valor agregado definidos en la
ERS:

- **Recomendación de jugadas (`RF-11`)**: En cada turno, tras el lanzamiento de dados, el servidor
  DEBE analizar el estado del tablero y enviar al jugador activo una sugerencia de jugada óptima
  acompañada de su justificación textual.
- **Jugador Bot autónomo (`RF-12`)**: El sistema DEBE permitir incorporar Bots en sala; cada Bot
  DEBE respetar las reglas de turno, calcular sus jugadas autónomamente en el servidor e
  interactuar en la sesión mediante sus jugadas visibles en el tablero y avisos de turno/jugada.
- **Módulo estadístico y probabilidad de victoria (`RF-13`)**: Los usuarios autenticados DEBEN
  poder consultar el historial de sus últimas partidas, la tabla de clasificación (leaderboard) con
  más victorias y el cálculo de probabilidad de victoria para un jugador específico basado en su
  registro histórico de partidas jugadas frente a ganadas.

Justificación: Eleva a alcance obligatorio los componentes que definen la naturaleza "recargada"
del proyecto según el análisis posterior de la ERS.

### VII. Trazabilidad de Asistencia de IA y Documentación Técnica (NO NEGOCIABLE)

Todo fragmento de código, componente, prueba o artefacto generado o asistido mediante Inteligencia
Artificial DEBE quedar explícitamente referenciado en la documentación técnica del proyecto
(`Nota 4` del enunciado; sección `2.4` de la ERS).

La arquitectura del sistema y su modelo de objetos DEBEN mantenerse documentados mediante diagramas
de clases y de arquitectura actualizados (`Nota 3` del enunciado) junto con los contratos de
eventos entre servidor y cliente.

Justificación: Responde a una exigencia académica explícita de transparencia sobre autoría asistida
por IA y documentación arquitectónica verificable.

## Restricciones Arquitectónicas y Tecnológicas

- **Precedencia de Fuentes de Requisitos**: Este proyecto se rige por el enunciado original
  (`proyecto_final_distribuidos_2026-2.pdf`) y su análisis posterior bajo IEEE Std. 830-1998
  (`Especificación de Requisitos de Software (ERS) - Parqués Distribuido.pdf`). Ante opciones
  abiertas en el enunciado inicial (como clientes de escritorio, Unity o móvil nativo frente a
  cliente web, o Bots opcionales frente a Bots esenciales), prevalecen las decisiones cerradas en
  la ERS (`RD-02`, `RF-12`) y la decisión del equipo de usar React; respecto a la topología del
  tablero, prevalece la distribución exacta validada por el equipo sobre `Figura 1` (`68` casillas
  externas + `28` de pasillos = `96` de recorrido, `8` Seguros, `4` Salidas, `4` cárceles y `1`
  `meta` central) sobre la mención textual de `12` seguros en la ERS.
- **Interfaces Externas Obligatorias**:
  - `IE-01` (UI Web en React): Aplicación web en React con tablero gráfico de 4 jugadores (68
    casillas externas, 8 seguros, 4 salidas, 4 cárceles, 4 pasillos de 7 casillas y meta central),
    controles de dados, nombres visibles de oponentes, panel de recomendación justificada, vista de
    estadísticas/clasificación y movimiento de fichas mediante selección o arrastre hacia la
    casilla destino.
  - `IE-02` (Comunicaciones por Eventos Unicast/Broadcast): Comunicación cliente-servidor mediante
    Sockets sobre TCP/IP (con soporte estándar de navegador WebSockets/Sockets) mediante mensajes
    estructurados por evento (JSON) con carga mínima necesaria desde React (credenciales en
    autenticación; intención de usuario y sala en juego) y respuestas del servidor explícitamente
    clasificadas en **unicast** (sesión personal, errores, mensajes privados) o **broadcast**
    (estado general del tablero, turnos y sala).
  - `IE-03` (Persistencia): Interfaz desacoplada accesible desde Python para persistir cuentas de
    usuario, credenciales con hash seguro, historial de partidas y métricas de clasificación.

## Flujo de Desarrollo, Verificación y Calidad

- **Trazabilidad Spec Kit**: Toda especificación funcional (`/speckit-specify`) y plan técnico
  (`/speckit-plan`) DEBE referenciar explícitamente los identificadores aplicables de la ERS
  (`RF-01`–`RF-13`, `IE-01`–`IE-03`, `RR-01`–`RR-02`, `RD-01`–`RD-02`, `RNF-01`–`RNF-03`).
- **Contratos Iniciales para Desarrollo Paralelo**: Antes de iniciar la implementación en paralelo
  de frontend (React) y backend (Python), el contrato compartido de eventos DEBE definir cada
  evento entrante (payload mínimo requerido) y cada evento saliente clasificado explícitamente como
  `unicast` o `broadcast`.
- **Puertas de Verificación de Concurrencia y Reglas**: Ninguna implementación de máquina de estados
  del Parqués, semaforización por turnos, sincronización de relojes, recuperación ante desconexiones,
  Bots, recomendador o repositorios de persistencia PUEDE aceptarse sin pruebas automatizadas
  reproducibles que verifiquen casos nominales, condiciones de borde, latencia (`<= 500 ms`) y
  ausencia de interbloqueos ante caídas abruptas de clientes.
- **Integridad de Contratos y Referencias IA**: Cualquier cambio en los esquemas de eventos TCP/IP
  o WebSockets DEBE actualizar el contrato compartido antes o durante la implementación, y todo
  artefacto asistido por IA DEBE registrar su atribución correspondiente en la documentación técnica.

## Governance

Esta constitución prevalece sobre cualquier otra práctica, documento auxiliar o decisión ad hoc de
implementación dentro del repositorio. Ninguna especificación, plan de diseño o tarea puede
omitir, relajar o contradecir un requisito marcado como `DEBE` o `NO DEBE` en este documento.

**Procedimiento de Enmienda**: Toda modificación a principios, restricciones o precedencia
documental DEBE proponerse mediante una actualización explícita de `.specify/memory/constitution.md`
que documente la motivación del cambio, su impacto en las especificaciones y planes vigentes y su
conformidad con los entregables obligatorios de la asignatura Sistemas Distribuidos.

**Política de Versionado**: La versión constitucional sigue el formato semántico `MAJOR.MINOR.PATCH`:
- `MAJOR`: Eliminación o redefinición incompatible de principios obligatorios o restricciones
  arquitectónicas.
- `MINOR`: Adición de nuevos principios/secciones o expansión material de reglas de gobernanza.
- `PATCH`: Aclaraciones editoriales, correcciones tipográficas o precisiones sin cambio normativo.

**Expectativas de Revisión de Cumplimiento**: Todo `/speckit-plan` DEBE superar la sección
`Constitution Check` antes de iniciar diseño detallado o implementación; `/speckit-analyze` DEBE
clasificar cualquier conflicto con principios `DEBE` o `NO DEBE` como hallazgo `CRITICAL`
bloqueante; y toda revisión de código o entrega parcial DEBE verificar el cumplimiento de la
autoridad del servidor, la topología exacta del tablero, el stack React con eventos
`unicast`/`broadcast`, la concurrencia segura y la trazabilidad de IA.

**Version**: 2.0.0 | **Ratified**: 2026-11-29 | **Last Amended**: 2026-11-29
