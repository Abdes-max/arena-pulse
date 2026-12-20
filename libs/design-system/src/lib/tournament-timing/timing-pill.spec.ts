import { TestBed } from '@angular/core/testing';
import { TimingPill } from './timing-pill';

describe('TimingPill', () => {
  function render(start: string | null, end: string | null) {
    const fixture = TestBed.createComponent(TimingPill);
    fixture.componentRef.setInput('startDate', start);
    fixture.componentRef.setInput('endDate', end);
    fixture.detectChanges();
    return fixture.nativeElement.querySelector('.ap-timing-pill') as HTMLElement | null;
  }

  it('shows « À venir » for a tournament still to come', () => {
    const pill = render('2999-01-01T00:00:00.000Z', null);
    expect(pill?.textContent?.trim()).toBe('À venir');
    expect(pill?.classList).toContain('ap-timing-pill--upcoming');
  });

  it('shows « Passé » once over', () => {
    expect(render('2000-01-01T00:00:00.000Z', null)?.textContent?.trim()).toBe('Passé');
  });

  it('renders nothing without a date', () => {
    expect(render(null, null)).toBeNull();
  });
});
