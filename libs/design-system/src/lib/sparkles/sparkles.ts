import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  inject,
  input,
  viewChild,
} from '@angular/core';

interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rotation: number;
  spin: number;
  color: string;
  shape: 'star' | 'flake';
  twinkle: number;
}

const COLORS = ['#f5b942', '#ffd86b', '#fff3c4', '#e9a825', '#ffffff', '#c0c7d2', '#d98c3a'];

/**
 * Golden glitter that bursts over the page once, when it is first rendered
 * (the final ranking's podium). Pure canvas, no dependency; nothing at all
 * with "reduce motion", and the overlay never takes a tap or a click.
 */
@Component({
  selector: 'ap-sparkles',
  template: '<canvas #canvas class="ap-sparkles__canvas" aria-hidden="true"></canvas>',
  styles: `
    :host {
      position: fixed;
      inset: 0;
      z-index: 1000;
      pointer-events: none;
    }

    .ap-sparkles__canvas {
      width: 100%;
      height: 100%;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Sparkles {
  /** How long the glitter keeps falling, in ms (then it fades out). */
  readonly duration = input(3200);
  /** How many pieces. */
  readonly count = input(140);

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private frame = 0;

  constructor() {
    inject(DestroyRef).onDestroy(() => cancelAnimationFrame(this.frame));
    afterNextRender(() => this.start());
  }

  private start(): void {
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const canvas = this.canvas().nativeElement;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = window.innerWidth;
    const height = window.innerHeight;
    canvas.width = width * ratio;
    canvas.height = height * ratio;
    ctx.scale(ratio, ratio);

    // Two bursts from the top corners plus a light rain from the top edge.
    const sparkles: Sparkle[] = Array.from({ length: this.count() }, (_, i) => {
      const burst = i % 3;
      const fromLeft = burst === 0;
      const rain = burst === 2;
      const angle = rain
        ? Math.PI / 2 + (Math.random() - 0.5) * 0.6
        : fromLeft
          ? Math.PI / 4 + (Math.random() - 0.5) * 0.9
          : (3 * Math.PI) / 4 + (Math.random() - 0.5) * 0.9;
      const speed = rain ? 1 + Math.random() * 2 : 6 + Math.random() * 7;
      return {
        x: rain ? Math.random() * width : fromLeft ? 0 : width,
        y: rain ? -20 - Math.random() * height * 0.4 : height * 0.15,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - (rain ? 0 : 4),
        size: 3 + Math.random() * 5,
        rotation: Math.random() * Math.PI,
        spin: (Math.random() - 0.5) * 0.3,
        color: COLORS[Math.floor(Math.random() * COLORS.length)],
        shape: Math.random() < 0.45 ? 'star' : 'flake',
        twinkle: Math.random() * Math.PI * 2,
      };
    });

    const started = performance.now();
    const total = this.duration() + 800;
    const step = (now: number) => {
      const elapsed = now - started;
      ctx.clearRect(0, 0, width, height);
      const fade = elapsed > this.duration() ? 1 - (elapsed - this.duration()) / 800 : 1;
      for (const s of sparkles) {
        s.vx *= 0.985;
        s.vy = s.vy * 0.985 + 0.12;
        s.x += s.vx + Math.sin((elapsed + s.twinkle * 400) / 300) * 0.4;
        s.y += s.vy;
        s.rotation += s.spin;
        const shine = 0.55 + 0.45 * Math.sin(elapsed / 90 + s.twinkle);
        ctx.globalAlpha = Math.max(0, fade * shine);
        ctx.fillStyle = s.color;
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(s.rotation);
        if (s.shape === 'star') {
          drawStar(ctx, s.size);
        } else {
          ctx.fillRect(-s.size / 2, -s.size / 4, s.size, s.size / 2);
        }
        ctx.restore();
      }
      if (elapsed < total) {
        this.frame = requestAnimationFrame(step);
      } else {
        ctx.clearRect(0, 0, width, height);
      }
    };
    this.frame = requestAnimationFrame(step);
  }
}

// Four-point twinkle star.
function drawStar(ctx: CanvasRenderingContext2D, size: number): void {
  const r = size;
  const inner = size * 0.3;
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const radius = i % 2 === 0 ? r : inner;
    const a = (i * Math.PI) / 4;
    ctx.lineTo(Math.cos(a) * radius, Math.sin(a) * radius);
  }
  ctx.closePath();
  ctx.fill();
}
