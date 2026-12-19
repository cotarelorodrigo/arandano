# Workflows de Knock

Acá vive el código fuente de los workflows que Arándano dispara por Knock. El
repo es la fuente de verdad: lo que se edita en el dashboard de Knock se pierde
en el próximo `push`.

- `workflows/resumen-diario/`: mail nocturno de ventas del día. Las variables
  `data.*` del template son exactamente las claves de `datosDelMail`
  (`lib/notificaciones/resumen-diario.ts`); `knock/workflow.test.ts` lo verifica.

## Subir a development

Con `KNOCK_SERVICE_TOKEN` de `.env.dev` (no se escribe en ningún archivo; se
exporta sólo esa variable, no todo el `.env.dev`):

```bash
export KNOCK_SERVICE_TOKEN=$(grep '^KNOCK_SERVICE_TOKEN=' /root/arandano/.env.dev | cut -d= -f2-)
npx -y @knocklabs/cli workflow push --all --environment=development --commit \
  -m "motivo" --service-token "$KNOCK_SERVICE_TOKEN" --workflows-dir knock/workflows
```

`--all` + `--workflows-dir` es la forma que acepta la CLI; sube sólo lo que hay
en `knock/workflows/`. **Sólo `--environment=development`.** El service token es
de toda la cuenta, así que el flag es lo único que separa dev de production.

## Production

La promoción a production es un paso manual del rollout (ver el spec del resumen
diario), no parte de este flujo ni del `deploy.sh`.
