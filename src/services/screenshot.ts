export type ScreenRegion = { x: number; y: number; width: number; height: number }

function canvasContext(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Canvas is unavailable')
  }
  return context
}

export async function captureScreenFrame(signal: AbortSignal): Promise<HTMLCanvasElement> {
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  const video = document.createElement('video')
  const [track] = stream.getVideoTracks()
  const stop = () => {
    stream.getTracks().forEach((item) => item.stop())
    video.pause()
    video.srcObject = null
  }
  // The picker can stay open as long as needed. Only the first video frame has a timeout.
  const timeout = window.setTimeout(stop, 10_000)
  signal.addEventListener('abort', stop)
  track?.addEventListener('ended', stop)
  try {
    signal.throwIfAborted()
    if (!track || track.readyState === 'ended') {
      throw new Error('Screen sharing ended')
    }
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    signal.throwIfAborted()
    if (!video.videoWidth || !video.videoHeight) {
      throw new Error('No screen frame')
    }
    const context = canvasContext(video.videoWidth, video.videoHeight)
    context.drawImage(video, 0, 0)
    return context.canvas
  } finally {
    window.clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
    track?.removeEventListener('ended', stop)
    stop()
  }
}

export async function cropScreenshot(
  frame: HTMLCanvasElement,
  region: ScreenRegion
): Promise<File> {
  const { x, y, width, height } = region
  const context = canvasContext(width, height)
  context.drawImage(frame, x, y, width, height, 0, 0, width, height)
  const blob = await new Promise<Blob>((resolve, reject) => {
    context.canvas.toBlob((result) => {
      if (result) {
        resolve(result)
      } else {
        reject(new Error('Unable to encode screenshot'))
      }
    }, 'image/png')
  })
  return new File([blob], `screenshot-${Date.now()}.png`, { type: 'image/png' })
}
