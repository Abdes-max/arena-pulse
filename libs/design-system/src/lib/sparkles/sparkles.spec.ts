import { TestBed } from '@angular/core/testing';
import { Sparkles } from './sparkles';

describe('Sparkles', () => {
  it('renders a non-interactive, hidden-from-screen-readers canvas', () => {
    const fixture = TestBed.createComponent(Sparkles);
    fixture.detectChanges();

    const canvas: HTMLCanvasElement = fixture.nativeElement.querySelector('canvas');
    expect(canvas).not.toBeNull();
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
    expect(getComputedStyle(fixture.nativeElement).pointerEvents).toBe('none');
  });
});
