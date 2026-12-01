# Feature Specification: Sistema de Parqués Distribuido

**Feature Branch**: `001-parques-distribuido`

**Created**: 2026-11-29

**Status**: Draft

**Input**: User description: "tenemos dos documentos pdf, los cuales definen que se queria hacer de el sistema y los requerimientos funcionales que salieron de el analisis de el sistema."

## Clarifications

### Session 2026-11-29

- Q: Cuando un jugador mueve una sola ficha sumando ambos dados, ¿las capturas se evalúan únicamente en la casilla de destino final o también en la casilla intermedia tras el primer dado? → A: Solo en la casilla de destino final donde quede cada ficha movida (sin captura intermedia al sumar ambos dados; al dividir los dados entre dos fichas, se evalúa el destino final de cada una).
- Q: ¿Cómo deben comportarse varias fichas ubicadas en una misma casilla respecto al paso de otras fichas y las capturas en casillas ordinarias? → A: Sin bloqueos de paso: varias fichas pueden compartir cualquier casilla, en Seguro/Salida conviven sin captura y en casilla ordinaria de destino el atacante captura todas las fichas rivales presentes allí.
- Q: ¿Qué distribución exacta de tablero debemos fijar entre la imagen de referencia y el texto de la ERS? → A: 68 casillas externas (17 por cuadrante: Salida + 6 blancas + Seguro lateral + 4 blancas + Seguro de punta + 4 blancas; 4 Salidas y 8 Seguros) + 28 casillas en 4 pasillos de color (7 por jugador) = 96 casillas de recorrido, además de 4 cárceles conectadas hacia su respectiva Salida y 1 casilla central común de llegada (meta) hacia la cual apuntan los 4 pasillos.
- Q: ¿Cómo se gestiona la inclusión de Bots y el inicio de la partida dentro de la sala de espera cuando hay entre 2 y 4 participantes? → A: El primer usuario humano que ingresa a la sala libre actúa como anfitrión (rol reasignable al siguiente humano si abandona), gestiona la inclusión o retiro de Bots e inicia manualmente la partida cuando haya de 2 a 4 participantes con color único.
- Q: ¿Qué debe hacer el sistema si un participante humano con el turno activo permanece conectado pero no realiza ninguna acción (lanzar o mover)? → A: Límite de 60 segundos por turno; si vence sin completar la acción, el sistema pasa el turno automáticamente al siguiente participante a la derecha (sin ejecutar movimientos automáticos) y notifica a la sala.

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Registro, Autenticación y Gestión de Sala de Parqués (Priority: P1)

Un jugador ingresa al sistema, registra una cuenta nueva o inicia sesión con su usuario y contraseña
y accede a la sala única de partida de Parqués. El primer jugador humano en ingresar asume como
anfitrión (pudiendo agregar o retirar participantes Bot). En la sala cada participante visualiza a
los demás, escoge un color único entre los cuatro disponibles y, cuando hay entre 2 y 4
participantes listos, el anfitrión inicia manualmente la partida bloqueando el ingreso de cualquier
nuevo jugador al juego hasta que la partida en curso concluya.

**Why this priority**: Sin identidad de usuario verificada ni conformación controlada de salas de 2 a
4 participantes con colores únicos, ninguna partida puede comenzar ni atribuir resultados.

**Independent Test**: Se puede probar de forma independiente registrando dos o más usuarios,
validando rechazos privados por credenciales inválidas o color repetido, confirmando que todos en
la sala ven los nombres de sus contrincantes y verificando el bloqueo de la sala al iniciar.

**Acceptance Scenarios**:

1. **Given** un usuario sin cuenta en el sistema, **When** envía un nombre de usuario disponible y
   una contraseña válida para registrarse, **Then** el sistema crea su cuenta protegiendo la
   contraseña, confirma el registro únicamente a ese usuario y le permite iniciar sesión.
2. **Given** un usuario con credenciales registradas o inválidas, **When** intenta iniciar sesión
   con datos incorrectos o solicita entrar a una sala sin haberse autenticado, **Then** el sistema
   deniega el acceso y entrega un mensaje de error únicamente a ese usuario sin afectar a terceros.
3. **Given** una sala de espera con menos de 4 participantes, **When** un jugador autenticado elige
   un color libre, **Then** todos los participantes de la sala ven actualizado el listado de
   jugadores y colores ocupados; si elige un color ya tomado, recibe un rechazo privado.
4. **Given** una partida iniciada con entre 2 y 4 participantes (humanos o Bots) y colores únicos,
   **When** otro usuario autenticado intenta ingresar a esa partida en curso, **Then** el sistema
   bloquea el ingreso y notifica únicamente al solicitante que la partida está en curso hasta que
   finalice.

---

### User Story 2 - Partida Centralizada por Turnos, Reglas de Parqués y Victoria (Priority: P1)

Los participantes ya reunidos en una partida sincronizan el inicio del juego, determinan por dados
quién abre el turno y juegan por turnos hacia la derecha sobre el tablero de 4 colores bajo control
autoritativo centralizado, moviendo sus 4 fichas desde la cárcel hasta la meta y aplicando pares,
capturas, seguros y condición de victoria.

**Why this priority**: Es la funcionalidad central del producto; representa la mecánica completa del
Parqués multijugador en red equivalente a un juego centralizado.

**Independent Test**: Se puede probar ejecutando una partida completa de 2 a 4 jugadores desde el
lanzamiento inicial de desempate hasta que un jugador lleva sus 4 fichas a la meta, verificando
bloqueos de turno, pares, capturas y zonas inmunes.

**Acceptance Scenarios**:

1. **Given** una partida recién iniciada con referencias temporales alineadas, **When** los
   participantes realizan el lanzamiento inicial de dados, **Then** el sistema otorga el primer
   turno al participante con el mayor valor y bloquea las acciones de todos los demás participantes,
   haciendo visible el estado y turno actual a toda la sala.
2. **Given** un participante en turno con sus 4 fichas en la cárcel, **When** lanza los dados
   hasta 3 intentos y obtiene pares (presadas), **Then** salen sus 4 fichas a su casilla de Salida
   y conserva el turno para lanzar de nuevo.
3. **Given** un participante en turno con 1, 2 o 3 fichas en la cárcel y al menos 1 ficha en juego
   que obtiene pares en su lanzamiento, **When** decide cómo aplicar la salida, **Then**: con 3
   fichas en cárcel puede sacar las 3 fichas a su casilla de Salida; con 2 fichas en cárcel puede
   elegir sacar ambas a Salida y repetir turno, o sacar 1 ficha a Salida y mover otra ficha en
   juego el valor de un solo dado; con 1 ficha en cárcel puede sacarla y elegir repetir turno (o
   mover otra ficha en juego el valor de un solo dado si aplica).
4. **Given** un participante en turno regular con fichas en juego y 2 dados lanzados por el sistema,
   **When** arrastra o selecciona mover una sola ficha la suma total secuencial o dividir ambos
   valores entre dos fichas distintas, **Then** el sistema valida el conteo exacto, actualiza el
   tablero para todos los participantes de la sala y rechaza de forma privada cualquier intento de
   movimiento ilegal o fuera de turno.
5. **Given** un participante en turno que obtiene pares, **When** completa el movimiento válido,
   **Then** conserva el turno; si obtiene 3 pares consecutivos en el mismo turno, el sistema le
   otorga el derecho de retirar/coronar directamente una ficha de su elección.
6. **Given** una o dos fichas movidas en un turno (ya sea 1 ficha sumando ambos dados o 2 fichas
   avanzando cada una el valor de un dado), **When** el movimiento es validado, **Then** el sistema
   evalúa capturas únicamente sobre la casilla de destino final de cada ficha movida (sin capturar en
   casillas intermedias de paso); si esa casilla es ordinaria y está ocupada por una ficha rival, la
   envía a su cárcel y lo refleja a toda la sala, mientras que las fichas en Seguro, Salida o su
   propio pasillo de meta permanecen inmunes.
7. **Given** un participante con 3 fichas ya en la meta, **When** lleva su cuarta ficha hasta la
   casilla final (meta), **Then** el sistema lo declara ganador ante toda la sala, cierra la
   partida, registra las estadísticas y libera el bloqueo de la sala.

---

### User Story 3 - Tolerancia a Desconexiones y Recuperación de Partida (Priority: P2)

Si un participante pierde conexión de forma definitiva durante una partida activa —incluso si en
ese momento poseía el turno activo—, la partida continúa sin bloquearse ni detenerse para los
demás jugadores.

**Why this priority**: En un juego en red entre múltiples participantes, una caída sin recuperación
congela la partida y arruina la experiencia distribuida.

**Independent Test**: Se puede probar desconectando abruptamente a un jugador tanto fuera de turno
como mientras tiene el turno activo, comprobando la limpieza de sus fichas y la continuidad del
flujo hasta la victoria o victoria por defecto.

**Acceptance Scenarios**:

1. **Given** una partida activa con 3 o 4 participantes donde uno pierde conexión de forma
   definitiva, **When** se confirma la desconexión del jugador, **Then** el sistema retira todas las
   fichas de ese participante del tablero, notifica a los participantes restantes y continúa la
   rotación de turnos sin interrupción.
2. **Given** una partida activa donde el jugador desconectado poseía el turno activo, **When** el
   sistema procesa su salida, **Then** libera el bloqueo de turno de inmediato y habilita al
   siguiente participante activo a su derecha sin quedar en espera indefinida.
3. **Given** una partida activa donde tras una desconexión queda únicamente 1 participante activo,
   **When** el sistema actualiza la lista de jugadores activos, **Then** declara ganador por defecto
   al participante restante, registra el resultado y libera la sala.

---

### User Story 4 - Asistencia de Jugada Recomendada y Participación de Bots (Priority: P2)

Durante el desarrollo de una partida, el sistema asiste al jugador en turno recomendándole la mejor
jugada posible con explicación textual y permite incorporar jugadores Bot autónomos e interactivos
como participantes completos de la sala.

**Why this priority**: Constituyen los componentes inteligentes y diferenciales de la versión
"recargada" exigida como esencial en la especificación de requisitos.

**Independent Test**: Se puede probar iniciando una partida con al menos 1 jugador humano y 1 Bot,
verificando que tras cada tirada del humano aparece una recomendación justificada privada y que el
Bot ejecuta jugadas legales en su turno e interactúa en la sesión.

**Acceptance Scenarios**:

1. **Given** un jugador humano en turno que acaba de obtener el resultado de los dados, **When**
   el sistema evalúa el estado actual del tablero, **Then** entrega únicamente a ese jugador activo
   una recomendación de mejor jugada acompañada de su justificación textual (por ejemplo, capturar
   ficha rival, asegurar ficha o avanzar la ficha más adelantada).
2. **Given** una sala de espera con espacio disponible (hasta 4 participantes en total), **When** el
   anfitrión agrega o retira un Bot como participante, **Then** el Bot ocupa un color único, aparece
   visible para los demás participantes y respeta el bloqueo de sala una vez iniciada la partida; si
   un usuario no anfitrión intenta gestionar Bots o iniciar la partida, recibe un rechazo privado.
3. **Given** una partida en curso donde le corresponde el turno a un Bot, **When** se habilita su
   turno, **Then** el sistema ejecuta de manera autónoma el lanzamiento de dados y una jugada válida
   conforme a las reglas del Parqués, actualiza el tablero para toda la sala y emite los avisos de
   turno y jugada del Bot sin requerir chat de texto libre ni mensajes adicionales.

---

### User Story 5 - Historial Personal, Clasificación Global y Probabilidad de Victoria (Priority: P3)

Un usuario autenticado consulta fuera de partida su desempeño personal, la tabla de clasificación de
los jugadores con más victorias y la probabilidad estimada de que un jugador gane una partida según
su historial registrado.

**Why this priority**: Agrega trazabilidad histórica y análisis estadístico exigidos por el negocio,
pero depende de que existan partidas concluidas y usuarios registrados (P1).

**Independent Test**: Se puede probar autenticándose tras completar al menos una partida y
verificando que la vista estadística refleja la partida concluida, actualiza el ranking global y
calcula la probabilidad de victoria solicitada.

**Acceptance Scenarios**:

1. **Given** un usuario autenticado que ha participado en partidas finalizadas, **When** consulta su
   sección de estadísticas personales, **Then** recibe únicamente en su sesión el listado de sus
   últimas partidas jugadas con su resultado.
2. **Given** un usuario autenticado, **When** consulta la tabla de clasificación (leaderboard) o la
   probabilidad de victoria de un jugador específico, **Then** el sistema muestra los jugadores con
   mayor número de victorias acumuladas y calcula la probabilidad solicitada a partir del registro
   histórico de partidas jugadas frente a ganadas.

---

### Edge Cases

- ¿Qué ocurre si un jugador intenta enviar una acción de movimiento o lanzamiento de dados cuando no
  es su turno o cuando ya finalizó su jugada? El sistema la rechaza de forma privada sin alterar el
  estado del tablero ni el turno vigente.
- ¿Qué ocurre si el resultado de los dados no permite ningún movimiento legal con ninguna ficha del
  jugador en turno (por ejemplo, fichas bloqueadas para entrar exactamente a la meta o todas en
  cárcel sin sacar pares)? El sistema detecta la ausencia de jugadas válidas, notifica el paso de
  turno (o siguiente intento si aplica) y evita que la partida quede atascada.
- ¿Qué ocurre si un jugador intenta registrarse con un nombre de usuario ya existente o iniciar
  sesión estando sin conexión estable? El sistema rechaza el registro duplicado con mensaje privado
  claro y no permite crear cuentas duplicadas ni acceder sin autenticación válida.
- ¿Qué ocurre si se intenta iniciar una partida con menos de 2 participantes o con más de 4, o con
  dos participantes intentando usar el mismo color? El sistema impide el inicio y exige entre 2 y 4
  participantes con colores distintos.
- ¿Qué ocurre cuando se consulta la probabilidad de victoria de un jugador recién registrado sin
  partidas jugadas previas? El sistema debe devolver un valor definido sin fallar por división entre
  cero e indicar la ausencia de historial previo.
- ¿Qué ocurre si un jugador con 1 o 2 fichas en la cárcel obtiene pares pero ninguna de sus fichas en
  juego tiene un movimiento legal para el valor del dado? El sistema habilita únicamente la opción
  de sacar las fichas disponibles de la cárcel a Salida y repetir turno (o pasar turno si ninguna
  acción legal existe).
- ¿Qué ocurre si el jugador humano en turno permanece conectado pero no lanza ni completa su
  movimiento dentro de los 60 segundos asignados? Al vencer el tiempo límite, el sistema pasa
  automáticamente el turno al siguiente participante a su derecha sin ejecutar jugadas automáticas y
  notifica el cambio de turno a toda la sala.
- ¿Qué ocurre si en el lanzamiento inicial de desempate dos o más jugadores obtienen la misma
  puntuación máxima? Únicamente los participantes empatados repiten el lanzamiento de 2 dados en
  rondas sucesivas hasta obtener un ganador único del primer turno.
- ¿Qué ocurre si en un turno regular ni la suma de ambos dados ni la división entre dos fichas es
  legal, pero uno de los dos dados sí tiene un movimiento válido? El sistema permite mover ese
  único dado válido y aplica la regla de retención (si hubo pares) o paso de turno correspondiente.

## Requirements *(mandatory)*

### Functional Requirements

- **FR-001**: El sistema DEBE permitir a los usuarios registrarse con un nombre de usuario único
  (insensible a mayúsculas, de 3 a 24 caracteres válidos) y una contraseña (de 6 a 128 caracteres),
  protegiendo las credenciales de forma irreversible y exigiendo autenticación válida antes de
  acceder a una sala o consultar estadísticas (ERS: RF-01, RNF-01).
- **FR-002**: El sistema DEBE gestionar una única sala global activa a la vez para entre 2 y 4
  participantes (humanos o Bots), asignando el rol de anfitrión al primer jugador humano en
  ingresar (y reasignándolo al siguiente jugador humano en orden de llegada si el anfitrión abandona
  la sala), permitiendo únicamente al anfitrión iniciar la partida manualmente cuando haya entre 2 y
  4 participantes con color único, mostrando los nombres de todos los participantes de la sala y
  bloqueando nuevos ingresos hasta que la partida en curso finalice y la sala quede libre (ERS:
  RF-02).
- **FR-003**: El sistema DEBE alinear las referencias temporales de todos los participantes
  conectados al iniciar cada partida para garantizar el ordenamiento temporal consistente de los
  eventos del juego (ERS: RF-03).
- **FR-004**: El sistema DEBE determinar el primer turno mediante un lanzamiento inicial de 2 dados
  (mayor puntuación inicia; ante empate en el puntaje máximo, únicamente los empatados relanzan 2
  dados hasta obtener ganador único), rotar los turnos hacia la derecha, habilitar únicamente las
  acciones del participante en turno mientras bloquea a los demás participantes y aplicar un límite
  de 60 segundos por turno tras el cual, si no hubo acción completada, pasa el turno automáticamente
  al siguiente participante sin ejecutar jugadas automáticas (ERS: RF-04).
- **FR-005**: El sistema DEBE iniciar todas las fichas (4 por jugador) en la cárcel respectiva y
  aplicar las siguientes reglas de salida por pares (presadas):
  - Cuando un participante tenga todas sus fichas activas restantes en la cárcel (sin fichas en recorrido
    en el tablero, por ejemplo las 4 en cárcel o 3 en meta/cielo y 1 en cárcel), dispone de hasta 3 intentos
    en su turno; al obtener pares, salen las fichas disponibles a su casilla de Salida y repite turno lanzando
    de nuevo. El primer par obtenido para salir de la cárcel la primera vez al iniciar la partida NO CUENTA para
    la racha de 3 pares seguidos para salir al cielo (`consecutive_pairs` permanece en 0). La racha hacia la
    coronación se contabiliza a partir de los pares obtenidos en los lanzamientos siguientes con fichas en juego.
  - Cuando tenga 2 o más fichas en la cárcel (y fichas en juego), al obtener pares la salida de fichas a Salida
    consume ambos dados (`EXIT_ALL`), concluyendo las jugadas de fichas del turno y repitiendo turno por pares.
  - Cuando tenga 1 ficha en la cárcel y al menos 1 ficha en juego en el tablero, al obtener pares el jugador
    saca la ficha de la cárcel a Salida y conserva el valor del otro dado para mover cualquier otra ficha en
    juego (`EXIT_ONE_AND_MOVE`), conservando el turno para volver a lanzar dados por haber obtenido pares (ERS: RF-05).
- **FR-006**: El sistema DEBE generar todos los lanzamientos de dados de forma centralizada fuera
  del control del jugador, forzando a mover ambos dados (`MOVE_SUM` o `MOVE_SPLIT`) siempre que sea
  legalmente posible sin permitir descartar dados arbitrariamente (ERS: RF-06, RNF-01).
  Aplica las siguientes reglas obligatorias de dados y movimiento:
  - **Uso obligatorio de ambos dados**: Si el jugador tiene una sola ficha en juego y la suma de ambos
    dados no excede la meta, o si tiene varias fichas y puede dividir los dados entre ellas, está obligado
    a utilizar ambos dados.
  - **Excepción de exceso al entrar a meta**: Si una ficha está cerca de coronar y la suma de los dos dados
    se pasa de META, se autoriza mover el valor de un solo dado si este permite entrar exactamente a META
    (o acercarse sin pasarse), perdiéndose el segundo dado. Si ambos dados por separado se pasan de META y
    no hay otra ficha para mover, se pierde el turno (`NO_LEGAL_MOVES`).
  - **Tirada de un solo dado en la recta final**: Cuando al jugador le quede una sola ficha en juego (las
    otras 3 ya coronadas en `META`) y esta se encuentre en la recta final (a 6 o menos casillas de coronar),
    el sistema DEBE lanzar UN SOLO DADO (`dice: [d]`), garantizando equilibrio probabilístico ($1/6$) y
    evitando la imposibilidad matemática de coronar a 1 casilla de meta con dos dados.
- **FR-007**: El sistema DEBE retener el turno del jugador cuando obtenga pares y otorgar el derecho de
  retirar/coronar directamente del juego una ficha elegida por el jugador al lograr 3 pares consecutivos en el
  mismo turno (`WAIT_CROWN_CHOICE`); tras coronar una ficha a la meta, no se pasa al siguiente turno: el jugador
  conserva el turno por haber obtenido pares, el contador de pares para salir al cielo se reinicia a 0 y continúa
  jugando, pudiendo coronar fichas adicionales al acumular 6, 9 o 12 pares seguidos (ERS: RF-07).
- **FR-008**: El sistema DEBE modelar el tablero de 4 colores con 68 casillas en el anillo
  externo común (4 cuadrantes de 17 casillas: Salida, 6 ordinarias, Seguro lateral, 4 ordinarias,
  Seguro de punta conectado al pasillo de meta propio y 4 ordinarias, totalizando 4 Salidas, 8
  Seguros y 56 casillas ordinarias), 4 pasillos de llegada de 7 casillas por color (28 casillas,
  completando 96 casillas de recorrido), 4 cárceles conectadas directamente hacia su respectiva
  casilla de Salida y 1 casilla central común de llegada (`meta`) a la que convergen los 4
  pasillos; DEBE permitir la coexistencia de múltiples fichas en una misma casilla sin generar
  bloqueos de paso para terceros, evaluar capturas únicamente en la casilla de destino final de
  cada ficha movida (sin captura en pasos intermedios cuando se suman dos dados en una misma
  ficha), enviar a su cárcel a todas las fichas rivales ubicadas en una casilla ordinaria de destino
  e impedir capturas sobre fichas ubicadas en Seguro, Salida o su propio pasillo de meta ante avances
  ordinarios por el tablero. Como excepción fundamental del Parqués colombiano, cuando el dueño de una casilla
  de Salida sale directamente de la cárcel por pares (`JAIL_EXIT_ALL` o `JAIL_EXIT_ONE_AND_MOVE`), captura
  automáticamente y envía a la cárcel a todas las fichas rivales que estén ocupando su casilla de Salida en ese instante
  (si hay varias fichas rivales en su salida, las captura a todas) (ERS: RF-08, IE-01).
- **FR-009**: Ante la desconexión definitiva de un participante en partida activa, el sistema DEBE
  retirar sus fichas del tablero, liberar el bloqueo si poseía el turno activo, continuar el juego
  entre los participantes restantes y declarar ganador por defecto si solo queda 1 participante
  activo (ERS: RF-09, RNF-02).
- **FR-010**: El sistema DEBE declarar ganador de la partida al primer participante que lleve sus 4
  fichas hasta la casilla final (meta), concluyendo la partida, registrando las estadísticas y
  liberando el bloqueo de sala (ERS: RF-10).
- **FR-011**: En cada turno tras el lanzamiento de dados, el sistema DEBE calcular de forma
  centralizada y entregar de forma privada al jugador activo la mejor jugada recomendada junto con
  una justificación textual comprensible (ERS: RF-11).
- **FR-012**: El sistema DEBE permitir al anfitrión incorporar o retirar participantes Bot autónomos
  dentro de la sala antes de iniciar la partida, los cuales DEBEN respetar turnos y reglas del
  Parqués, ejecutar jugadas válidas calculadas en el entorno centralizado e interactuar en la sesión
  exclusivamente mediante sus acciones de juego en el tablero y avisos visibles de turno y jugada,
  sin chat libre ni mensajes adicionales (ERS: RF-12).
- **FR-013**: El sistema DEBE permitir a los usuarios autenticados consultar de forma privada el
  historial de hasta sus últimas 10 partidas concluidas, la tabla de clasificación global
  (leaderboard) con el Top 10 de jugadores con más victorias y el cálculo de probabilidad de
  victoria de un jugador específico basado en su historial de partidas jugadas frente a ganadas
  (ERS: RF-13).
- **FR-014**: El sistema DEBE diferenciar la visibilidad de toda respuesta emitida tras acciones de
  usuario: entregar de forma privada al usuario solicitante los resultados de sesión personal,
  errores de validación, recomendaciones de turno y consultas estadísticas, y compartir con todos
  los participantes de la sala toda actualización del tablero, turnos, capturas, estado de sala y
  resultado final (ERS: IE-01, IE-02).
- **FR-015**: El cliente de usuario DEBE ofrecer una interfaz gráfica web con el tablero completo de
  4 jugadores, controles de lanzamiento de dados, nombres visibles de oponentes, movimiento de
  fichas mediante selección o arrastre hacia la casilla destino, panel de recomendación y vista de
  estadísticas, operable en los principales sistemas operativos de escritorio modernos (ERS: IE-01,
  RD-02, RNF-03).

### Key Entities *(include if feature involves data)*

- **Usuario (PlayerAccount)**: Representa a un jugador registrado; contiene nombre de usuario
  único, credencial protegida de forma irreversible y agregados históricos de partidas jugadas y
  ganadas.
- **Sala / Partida (GameRoom / Match)**: Representa una sesión de juego para 2 a 4 participantes;
  gestiona estado de acceso (esperando, en curso/bloqueada, finalizada), lista de participantes
  humanos y Bots, referencia temporal sincronizada, orden de turnos por la derecha y ganador.
- **Participante en Partida (Participant)**: Vincula un usuario o Bot con una partida; mantiene su
  color único asignado, estado de conexión (activo o desconectado), conteo de pares consecutivos y
  sus 4 fichas.
- **Ficha (Token)**: Pieza individual perteneciente a un participante; registra su ubicación exacta
  (cárcel, casilla del recorrido común, salida, seguro, pasillo de meta propio o meta finalizada).
- **Tablero (Board)**: Estructura fija de 4 colores compuesta por 68 casillas de recorrido externo
  (4 Salidas, 8 Seguros y 56 ordinarias), 4 pasillos de llegada de 7 casillas por color (28
  casillas de color que totalizan 96 casillas de recorrido), 4 cárceles dirigidas hacia su
  respectiva Salida y 1 casilla central común de llegada (`meta`) hacia la que apuntan los 4
  pasillos.
- **Registro Histórico de Partida (MatchRecord)**: Registro persistente de una partida concluida
  con fecha/hora, participantes, ganador y resultado individual por usuario para estadísticas,
  leaderboard y probabilidad de victoria.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Un usuario nuevo puede completar el registro, iniciar sesión y quedar listo dentro de
  una sala de partida en menos de 60 segundos.
- **SC-002**: El 100% de las partidas activas soportan de 2 a 4 participantes simultáneos (combinando
  humanos y Bots) impidiendo jugadas fuera de turno, colores duplicados o ingresos tardíos mientras
  la partida está en curso (ERS: RR-01, RF-02, RF-04).
- **SC-003**: El 95% de las jugadas válidas enviadas por el jugador en turno se validan y se
  reflejan en la vista del tablero de todos los participantes de la sala en 500 ms o menos bajo
  condiciones normales de red (ERS: RR-02).
- **SC-004**: El 100% de las reglas críticas del Parqués (salida de cárcel con pares, división o suma
  de dados, 3 pares consecutivos, capturas en casillas ordinarias, inmunidad en zonas protegidas y
  victoria con 4 fichas en meta) producen exactamente el mismo resultado esperado ante jugadas
  legales e impiden jugadas ilegales o manipulación de dados desde el cliente (ERS: RF-05–RF-10,
  RNF-01).
- **SC-005**: Ante la desconexión abrupta de cualquier participante (incluido quien tiene el turno
  activo), el 100% de las partidas restantes continúan su flujo normal de turnos o finalizan por
  victoria por defecto en menos de 5 segundos sin requerir reinicio del servicio (ERS: RF-09,
  RNF-02).
- **SC-006**: En el 100% de los turnos regulares de un jugador humano tras lanzar los dados, el
  sistema presenta una recomendación de jugada acompañada de una justificación textual legible antes
  de que el jugador realice su movimiento (ERS: RF-11).
- **SC-007**: Al concluir una partida, el historial personal, la tabla de clasificación y la
  probabilidad de victoria reflejan el resultado actualizado inmediatamente en la siguiente consulta
  del usuario autenticado (ERS: RF-10, RF-13).

## Assumptions

- Los usuarios disponen de un navegador web moderno con conectividad estable hacia el anfitrión de
  la partida y conocen las nociones elementales del Parqués colombiano.
- El cálculo de probabilidad de victoria (`RF-13`) utiliza por defecto la razón histórica entre
  partidas ganadas y partidas jugadas del usuario consultado (reportando `0%` o un valor base
  informativo cuando el usuario aún no registra partidas finalizadas).
- La entrada a la casilla final (`meta`) dentro del pasillo de color propio exige conteo exacto de
  dados, consistente con la regla general de validación exacta (`RF-06`).
- Cada evento emitido por el usuario envía únicamente los datos mínimos necesarios para la operación
  solicitada (credenciales para autenticación; intención de acción vinculada al usuario y sala en el
  juego), delegando validaciones y estado al entorno centralizado.
- La trazabilidad de asistencia de IA y los diagramas de arquitectura y clases (`Nota 3`, `Nota 4`,
  sección `2.4` de la ERS) se gestionarán como entregables documentales transversales durante las
  fases de planificación e implementación.
