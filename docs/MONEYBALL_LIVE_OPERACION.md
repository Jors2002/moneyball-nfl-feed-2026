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
