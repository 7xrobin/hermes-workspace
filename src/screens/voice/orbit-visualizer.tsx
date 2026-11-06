/**
 * AI-OS Voice Agent — Jarvis-style orbit visualizer.
 *
 * A single <canvas> driven by one requestAnimationFrame loop. It renders:
 *   - a glowing central core that breathes (and pulses with live audio),
 *   - a radial frequency spectrum ring (real FFT data when an analyser is
 *     attached; a synthetic shimmer otherwise),
 *   - three tilted elliptical orbits, each carrying a comet node,
 *   - a segmented rotating outer HUD ring.
 *
 * State only changes the *colour* and *energy* of the scene, so the loop never
 * restarts on a state change — it lerps toward the new target every frame.
 *
 * Audio reactivity is fed via `analyser`: the mic analyser while listening, the
 * TTS analyser while speaking. When null, the scene idles on synthetic motion.
 */
import { useEffect, useRef } from 'react'

export type VisualizerState =
  | 'idle'
  | 'listening'
  | 'transcribing'
  | 'thinking'
  | 'speaking'
  | 'error'

interface OrbitVisualizerProps {
  state: VisualizerState
  /** Active Web Audio analyser (mic or TTS), or null when silent. */
  analyser?: AnalyserNode | null
  className?: string
}

type RGB = [number, number, number]

/** Per-state target palette + baseline energy (0..1). Jarvis arc-cyan family. */
const STATE_STYLE: Record<VisualizerState, { color: RGB; energy: number }> = {
  idle: { color: [34, 224, 255], energy: 0.16 },
  listening: { color: [80, 240, 255], energy: 0.55 },
  transcribing: { color: [255, 181, 52], energy: 0.4 },
  thinking: { color: [255, 181, 52], energy: 0.5 },
  speaking: { color: [52, 240, 208], energy: 0.6 },
  error: { color: [255, 77, 106], energy: 0.35 },
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const rgba = (c: RGB, a: number) =>
  `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${a})`

export function OrbitVisualizer({
  state,
  analyser,
  className,
}: OrbitVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  // Latest props, read inside the (single) rAF loop without restarting it.
  const stateRef = useRef<VisualizerState>(state)
  const analyserRef = useRef<AnalyserNode | null>(analyser ?? null)
  stateRef.current = state
  analyserRef.current = analyser ?? null

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    let raf = 0
    let width = 0
    let height = 0
    let dpr = 1

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      dpr = Math.min(window.devicePixelRatio || 1, 2)
      width = rect.width
      height = rect.height
      canvas.width = Math.max(1, Math.round(width * dpr))
      canvas.height = Math.max(1, Math.round(height * dpr))
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(canvas)

    // Smoothed, animated quantities.
    const color: RGB = [...STATE_STYLE.idle.color]
    let energy = STATE_STYLE.idle.energy
    let level = 0 // smoothed instantaneous loudness (0..1)
    const spectrum = new Float32Array(64) // smoothed radial bar heights

    const freqData = new Uint8Array(256)
    const timeData = new Uint8Array(256)

    const start = performance.now()

    const readAudio = (): { loud: number; bins: Uint8Array | null } => {
      const an = analyserRef.current
      if (!an) return { loud: 0, bins: null }
      const binCount = Math.min(an.frequencyBinCount, freqData.length)
      an.getByteFrequencyData(freqData)
      an.getByteTimeDomainData(timeData)
      // RMS around 128 midpoint → perceived loudness.
      let sum = 0
      for (let i = 0; i < binCount; i++) {
        const v = (timeData[i] - 128) / 128
        sum += v * v
      }
      const rms = Math.sqrt(sum / Math.max(1, binCount))
      return { loud: Math.min(1, rms * 3.2), bins: freqData.subarray(0, binCount) }
    }

    const draw = (now: number) => {
      const t = (now - start) / 1000
      const st = stateRef.current
      const target = STATE_STYLE[st]

      // Ease colour + energy toward the current state.
      color[0] = lerp(color[0], target.color[0], 0.05)
      color[1] = lerp(color[1], target.color[1], 0.05)
      color[2] = lerp(color[2], target.color[2], 0.05)
      energy = lerp(energy, target.energy, 0.05)

      const { loud, bins } = readAudio()
      level = lerp(level, loud, loud > level ? 0.35 : 0.09) // fast attack, slow release

      const cx = width / 2
      const cy = height / 2
      const base = Math.min(width, height) / 2
      // Overall drive: baseline breathing + live audio.
      const breathe = 0.5 + 0.5 * Math.sin(t * 1.4)
      const drive = Math.min(1, energy * (0.55 + 0.45 * breathe) + level * 0.9)

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      ctx.save()
      ctx.translate(cx, cy)

      // ── Ambient glow ────────────────────────────────────────────────
      const glowR = base * (0.62 + drive * 0.3)
      const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, glowR)
      glow.addColorStop(0, rgba(color, 0.22 + drive * 0.22))
      glow.addColorStop(0.5, rgba(color, 0.08))
      glow.addColorStop(1, rgba(color, 0))
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(0, 0, glowR, 0, Math.PI * 2)
      ctx.fill()

      // ── Radial frequency spectrum ───────────────────────────────────
      const bars = spectrum.length
      const innerR = base * 0.34
      const maxBar = base * 0.4
      ctx.lineWidth = Math.max(1.5, base * 0.012)
      ctx.lineCap = 'round'
      for (let i = 0; i < bars; i++) {
        let mag: number
        if (bins && bins.length > 0) {
          // Sample the lower ~3/4 of the spectrum (where speech energy sits).
          const srcIdx = Math.floor((i / bars) * bins.length * 0.75)
          mag = (bins[srcIdx] ?? 0) / 255
        } else {
          // Synthetic shimmer when idle/no audio.
          mag =
            0.12 +
            0.1 * energy +
            0.08 * (0.5 + 0.5 * Math.sin(t * 2.1 + i * 0.5)) +
            0.05 * (0.5 + 0.5 * Math.sin(t * 3.7 + i * 1.3))
        }
        spectrum[i] = lerp(spectrum[i], mag, mag > spectrum[i] ? 0.4 : 0.12)
        const len = maxBar * (0.08 + spectrum[i] * (0.6 + drive * 0.7))
        // Mirror around the circle for symmetry.
        const angle = (i / bars) * Math.PI * 2 - Math.PI / 2
        const x0 = Math.cos(angle) * innerR
        const y0 = Math.sin(angle) * innerR
        const x1 = Math.cos(angle) * (innerR + len)
        const y1 = Math.sin(angle) * (innerR + len)
        ctx.strokeStyle = rgba(color, 0.35 + spectrum[i] * 0.55)
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.stroke()
      }

      // ── Tilted elliptical orbits + comets ───────────────────────────
      const orbits = [
        { rx: base * 0.62, ry: base * 0.24, tilt: t * 0.25, speed: 0.6 },
        { rx: base * 0.5, ry: base * 0.72, tilt: -t * 0.18 + 1.2, speed: -0.85 },
        { rx: base * 0.78, ry: base * 0.52, tilt: t * 0.12 + 2.4, speed: 0.42 },
      ]
      for (const o of orbits) {
        ctx.save()
        ctx.rotate(o.tilt)
        ctx.strokeStyle = rgba(color, 0.18 + drive * 0.15)
        ctx.lineWidth = Math.max(1, base * 0.006)
        ctx.beginPath()
        ctx.ellipse(0, 0, o.rx, o.ry, 0, 0, Math.PI * 2)
        ctx.stroke()
        // Comet node travelling the orbit.
        const ca = t * o.speed
        const px = Math.cos(ca) * o.rx
        const py = Math.sin(ca) * o.ry
        const nodeR = base * (0.02 + drive * 0.02)
        const nodeGlow = ctx.createRadialGradient(px, py, 0, px, py, nodeR * 4)
        nodeGlow.addColorStop(0, rgba(color, 0.95))
        nodeGlow.addColorStop(1, rgba(color, 0))
        ctx.fillStyle = nodeGlow
        ctx.beginPath()
        ctx.arc(px, py, nodeR * 4, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = rgba([255, 255, 255], 0.9)
        ctx.beginPath()
        ctx.arc(px, py, nodeR, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      // ── Segmented rotating HUD ring ─────────────────────────────────
      const hudR = base * 0.9
      const segments = 48
      ctx.save()
      ctx.rotate(t * 0.15)
      for (let i = 0; i < segments; i++) {
        const a = (i / segments) * Math.PI * 2
        const long = i % 6 === 0
        const r0 = hudR
        const r1 = hudR + base * (long ? 0.05 : 0.025)
        ctx.strokeStyle = rgba(color, long ? 0.5 : 0.22)
        ctx.lineWidth = long ? 2 : 1
        ctx.beginPath()
        ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0)
        ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1)
        ctx.stroke()
      }
      ctx.restore()

      // Two counter-rotating arc brackets for that HUD feel.
      ctx.lineWidth = Math.max(1.5, base * 0.01)
      ctx.strokeStyle = rgba(color, 0.55)
      ctx.beginPath()
      ctx.arc(0, 0, base * 0.86, t * 0.5, t * 0.5 + Math.PI * 0.4)
      ctx.stroke()
      ctx.beginPath()
      ctx.arc(0, 0, base * 0.86, t * 0.5 + Math.PI, t * 0.5 + Math.PI * 1.4)
      ctx.stroke()

      // ── Central core ────────────────────────────────────────────────
      const coreR = base * (0.2 + drive * 0.09)
      const core = ctx.createRadialGradient(0, 0, 0, 0, 0, coreR)
      core.addColorStop(0, rgba([255, 255, 255], 0.95))
      core.addColorStop(0.35, rgba(color, 0.9))
      core.addColorStop(1, rgba(color, 0))
      ctx.fillStyle = core
      ctx.beginPath()
      ctx.arc(0, 0, coreR, 0, Math.PI * 2)
      ctx.fill()

      // Core rim.
      ctx.strokeStyle = rgba(color, 0.7)
      ctx.lineWidth = Math.max(1.5, base * 0.012)
      ctx.beginPath()
      ctx.arc(0, 0, coreR * 1.15, 0, Math.PI * 2)
      ctx.stroke()

      ctx.restore()
      raf = requestAnimationFrame(draw)
    }

    raf = requestAnimationFrame(draw)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      className={className}
      style={{ width: '100%', height: '100%', display: 'block' }}
      aria-hidden="true"
    />
  )
}
