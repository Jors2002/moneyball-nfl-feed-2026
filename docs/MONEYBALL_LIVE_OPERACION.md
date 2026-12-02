# Moneyball — noticias, salud y late swap

El Control Center conecta un registro privado de reportes oficiales a su evaluación de salud. Una designación oficial puede cambiar los candidatos a titulares. Una práctica o restricción de snaps genera una señal de riesgo. El forecast archivado, el modelo vigente y las referencias K/DEF se conservan. Para cuantificar efectos médicos se requieren resultados comparables que permitan calibrarlos.

Late swap compara configuración, rosters y titulares de BRR en Sleeper. Coteja equipo y fecha de juego con Sleeper y la hora con nflverse. Conserva bloqueos individuales y muestra los plazos en Monterrey. Cuando el calendario discrepa, conserva el slot afectado y marca los totales como parciales. Muestra las referencias pendientes aparte del marcador observado. El FLEX admite RB/WR y, con los mismos jugadores y puntos, favorece al elegible con kickoff más tarde.

BRR usa WRRB_FLEX, best_ball=0 y max_subs=0 en la captura pública consultada. Una configuración distinta exige verificar sus bloqueos. [Mecánica de AutoSubs](https://support.sleeper.com/en/articles/9731991-how-does-player-autosubs-work) y [bloqueo del titular tras el inicio](https://support.sleeper.com/en/articles/3473234-why-was-someone-able-to-drop-their-starter-after-they-have-played).

## Captura privada

1. Prepara un directorio privado fuera del repo con permisos 0700. Guarda el catálogo de [Sleeper](https://api.sleeper.app/v1/players/nfl) como players.json.
2. Guarda temporada, semana, ventana verificada del calendario y URLs oficiales como live-config.json. Este ejemplo usa el reporte real de S13.

       {"season":2026,"week":13,"windowStart":"2026-11-30","windowEnd":"2026-12-07","sources":[{"team":"KC","url":"https://www.chiefs.com/news/week-13-injury-report-chiefs-vs-rams-2026"}]}

3. Ejecuta desde el repo:

       python moneyball_live_intelligence.py --config /ruta/privada/live-config.json --registry /ruta/privada/players.json --directory /ruta/privada/evidencia

   Agrega --previous /ruta/privada/evidencia/moneyball-live-<hash>.json para retener los eventos anteriores y sus fechas cuando falle una fuente. El log comienza con MB LIVE | S13 | ... eventos | ... fuentes fallidas. Los reportes no soportados aparecen en las fallas. Las fuentes secundarias pueden anotarse en secondary y quedan para revisión humana.
4. Sube el JSON a Drive privado del propietario. Conserva la versión anterior durante el ensayo.

## Instalación y aceptación en copia privada

1. Guarda una copia completa de los archivos actuales de tu proyecto Apps Script de laboratorio. Sustituye **Control Center.gs** con **apps_script/moneyball_control_center.gs** y **KDEF.gs** con **apps_script/moneyball_kdef.gs**. Usa los archivos completos. Los nombres de las pestañas pueden variar.
2. En el objeto privado que devuelve **moneyballControlConfig_**, configura **leagueId** y **liveEvidenceFileId**. Conserva **rosterId**, **radarFileId** y el resto de tu configuración.
3. Ejecuta **probarControlCenter** y **probarInteligenciaEnVivo**. Busca **MBCC OK | S<semana>** y **MB LIVE | S<semana> | CURRENT | ESCENARIO_CONDICIONAL** con insumos vigentes. **PARTIAL**, **COBERTURA_PARCIAL** y **BLOQUEADO** identifican insumos sin confirmar. Revisa Alineación → Late swap y coteja horarios, marcador y slots con Sleeper. Cubre un titular y un suplente de jueves y un jugador tardío. Verifica que un OUT vigente excluya al candidato y que un reporte secundario conserve las referencias.
4. En el laboratorio usa **Deploy → Test deployments → Web app**, con acceso del propietario. Tras aprobar el ensayo y recibir autorización, crea una versión y actualiza el deployment correspondiente. Verifica la URL y vuelve a ejecutar ambas funciones.
5. Para revertir, restaura los dos archivos anteriores y el ID de evidencia previo. Señala el deployment a la versión previa y vuelve a verificar el log y la carga del dashboard.

El productor local se probó con datos públicos reales de S13. El canal automático desde las dos automatizaciones de ChatGPT aún requiere un mecanismo de entrega autorizado y comprobado. La integración disponible recibe un archivo privado con hash verificado. La evidencia no cubierta, la conciliación completa de scoring y los resultados calibrados siguen pendientes.

## Cotejo privado de scoring, cruces y proveedores

**Alineación → Late swap → Impacto de reportes oficiales en la alineación** muestra la combinación anterior y la reoptimizada con el mismo marcador y los mismos bloqueos. Muestra las referencias restantes y el costo en puntos del cambio de elegibilidad si ambos totales están disponibles. La captura oficial puede cambiar quién entra en la combinación. El ajuste numérico a la proyección se conserva vacío mientras falte validación fuera de muestra.

Para reproducir insumos privados, ejecuta:

    python moneyball_live_replay.py --bundle /ruta/privada/insumos.json --output /ruta/privada/replay.json

El archivo recibe un objeto con mode, input y source_refs. El log esperado comienza con **MB REPLAY | modalidad | hash**. Formatos:

| Modalidad | Campos de input | Resultado |
| --- | --- | --- |
| scoring | scoring con reglas Sleeper, rows con key, position, stats y observed | Componentes, faltantes y diferencia contra el resultado observado |
| matchup | players, current, scenarios, own_observed, rival_observed, rival_remaining, locked_remaining, locked_slots y locked_bench_ids | Nueve puestos, margen por escenario, mejora de puntos frente al lineup actual y alternativa adversa |
| playoffs | league, rosters, bracket, nfl, regular_schedule por semana y scenarios por semana e ID de roster | Récord, PF, PA, seis puestos, byes y ruta S13–17 por escenario |
| market | market, incumbent, results, expected_scoring y roster opcional | Errores pareados, WIS y cobertura si existen intervalos comparables, regret y puntos del lineup |

Para matchup, conservative y favorable son mapas de puntos restantes por jugador. central toma las referencias de players. rival_remaining incluye los tres escenarios. locked_remaining detalla los puntos restantes de cada titular que ya se bloqueó en cada escenario. Un partido finalizado tiene resto explícito de 0. Durante un partido, conserva el marcador acumulado y aporta un resto por escenario. El informe deja las probabilidades vacías. Para playoffs, usa capturas públicas cotejadas con el estado de la liga. Un empate total de récord, PF y PA que afecta los seis puestos deja abierto el desempate. Un marcador igual en playoffs favorece al puesto más alto. [Desempates de Sleeper](https://support.sleeper.com/en/articles/4238872-can-i-set-tiebreakers).

Para mercado, congela cada pronóstico con freeze_market de moneyball8_market_benchmark.py, que exige receipt de fuente, permiso de conservación, scoring completo y captura anterior al kickoff. Entrega los dos objetos devueltos al replay. Si se va a evaluar la decisión de alineación, ambas capturas deben incluir roster_sha256 calculado con moneyball_live_events.digest antes del inicio. Los archivos y permisos de proveedores con suscripción deben permanecer en poder del propietario. Un resultado parcial o scoring distinto bloquea la comparación. El módulo de mercado preexistente del dashboard conserva sus capturas exploratorias, que no cuentan como fuente verificada para esta evaluación.

La validación con insumos reales de BRR produjo coincidencia de subtotales en 295 filas de S9 y S12. Los contadores omitidos mantienen la conciliación incompleta. Las pruebas de playoffs usaron reglas, tabla y cruces de Sleeper y tres marcadores explícitos de sensibilidad. Falta una fuente pregame externa autorizada y comparable para una prueba real de mercado. La evaluación emparejada se validó con datos sintéticos.

## Integridad de publicación

La corrida #37 publicó correctamente. #38 partió del mismo commit y GitHub rechazó su push con «fetch first» tras avanzar main. El grupo moneyball-feed por rama ya serializaba los jobs, pero los checkouts conservaban el commit del evento. Antes de subir los archivos, el nuevo control coteja la rama remota con GITHUB_SHA. El push sigue siendo fast-forward. Si main avanzó durante la publicación, el candidato queda SUPERSEDED. Errores de transporte o permisos con la rama remota sin cambios siguen fallando. [Corrida #37](https://github.com/Jors2002/moneyball-nfl-feed-2026/actions/runs/46773881406) y [corrida #38](https://github.com/Jors2002/moneyball-nfl-feed-2026/actions/runs/46773975929).

El log de GitHub Actions muestra MONEYBALL_PUBLICATION_WRITE PUBLISHED, ALREADY_PUBLISHED o SUPERSEDED. La tabla de integridad también muestra NO_CHANGE cuando corresponda. Ante SUPERSEDED, se requiere una corrida nueva sobre el main vigente. Para revertir el cambio tras una instalación autorizada, restaura juntos moneyball8_publication.py y .github/workflows/moneyball5.yml desde el commit previo.

## Bandeja privada para automatizaciones existentes

En el laboratorio, apunta **automationInboxFolderId** de moneyballControlConfig_ a una carpeta Drive privada del propietario. Cada aviso exportado debe contener producer (RADAR_MONEYBALL o MONEYBALL_PREKICKOFF), season, week, created_at y claims. Cada claim identifica player_id y kind (HEALTH, LINEUP, WAIVERS, CALENDAR o ROLE), summary, source_url, event_at, published_at y observed_at. Los horarios son ISO 8601 con zona. Usa URLs públicas directas sin parámetros de acceso.

Genera el recibo desde el repo:

    python moneyball_live_intelligence.py --notice /ruta/privada/aviso.json --directory /ruta/privada/evidencia

Log esperado: **MB NOTICE | S13 | 1 | REVIEW_ONLY | …**. Coloca el archivo _MBCC_NOTICE_ generado en la carpeta configurada, vía un conector de Drive autorizado para esa carpeta o por carga manual del propietario. Ejecuta **probarBandejaAutomatizaciones**. Con el aviso actual, el log esperado es **MB NOTICE INBOX | S13 | CURRENT | 1 | REVIEW_ONLY**. El panel está en Alineación → Avisos de automatización para revisar. La bandeja de la semana se limita a 50 archivos y muestra avisos de las últimas 24 horas. Conserva la captura original en un archivo privado por semana.

La prueba local produjo el mismo hash dos veces, dejó un archivo y verificó que la salida de Python se leyera y mostrara en el Control Center bajo Node. La lectura de archivos compartidos y alterados se rechaza en las pruebas. Un aviso entra como revisión humana, incluso si su fuente declarada es oficial. La ingestión médica sigue requiriendo el registro de evidencia generado por los adaptadores oficiales. Para revertir, restaura el Control Center anterior y la configuración privada anterior; se conservan los recibos en Drive. El envío desde tareas cloud y la lectura en Apps Script quedan sujetos a prueba con el conector y la cuenta del propietario. Las dos tareas locales de Codex visibles durante la revisión estaban pausadas.

## Revisión defensiva y validación predictiva

El adaptador de late swap conserva la DEF actual cuando la única ventaja de cambiarla proviene de las referencias matemáticas. La alternativa queda como condicionada bajo GM-DEF-001. Para revisar un cambio voluntario usa el expediente de Moneyball 8.2 con tres juegos DEF conciliados, evidencia nueva fechada y ventaja comprobada frente al escenario adverso. La pantalla deja disponible la contingencia legal cuando el calendario verifica un BYE. La prueba de regresión usa una alternativa con mayor referencia, comprueba que el titular se conserva y vuelve a evaluar con BYE.

Para promover un ajuste numérico hacen falta capturas pregame de semanas independientes, resultados cerrados con scoring comparable, evaluación cronológica y validación fuera de muestra. Los vintages duplicados de una semana cuentan como una sola semana. La revisión del registro privado encontró metodología y enlaces de mercado, pero la búsqueda de capturas registradas no arrojó archivos de mercado comparables. Conserva las capturas futuras antes del kickoff con sus permisos de reutilización y el perfil completo BRR.
