import { writeFile } from 'node:fs/promises'
import { chatModelIds } from '../src/services/api/modelCatalog.ts'
import { NVIDIA_BASE_URL } from '../src/services/api/nvidiaEndpoint.ts'

// GitHub Pages cannot read this public endpoint cross-origin in a visitor's browser.
async function publishedModels() {
  const response = await fetch(NVIDIA_BASE_URL + '/models', {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  })
  if (!response.ok) throw new Error('NVIDIA returned HTTP ' + response.status)
  const models = chatModelIds(await response.json())
  if (!models?.length) throw new Error('NVIDIA returned no chat models')
  return models
}

const models = await publishedModels().catch((error) => {
  console.warn('Keeping the bundled NVIDIA catalog:', error.message)
})
if (models) {
  const file = new URL('../src/services/api/nvidiaChatModels.json', import.meta.url)
  await writeFile(file, JSON.stringify(models, null, 2) + '\n')
  console.log('Bundled NVIDIA model IDs:', models.length)
}
