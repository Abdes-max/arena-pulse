import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge, Button, Select, SelectOption, TextField, TypeToConfirm } from 'design-system';
import { SnackbarService } from '../../../core/snackbar.service';
import { SuperAdminService } from '../../core/super-admin.service';
import { SuperAdminOrganizationRow } from '../../core/models';
import { SuperAdminBulkBar } from '../../shared/bulk-bar';
import { SuperAdminFilterBar } from '../../shared/filter-bar';
import { rowSelection } from '../../shared/row-selection';
import { runBulk } from '../../shared/run-bulk';
import { isInPeriod, matchesText, PERIOD_OPTIONS, PeriodFilter } from '../../shared/list-filters';
import { queryFilter } from '../../shared/query-filter';
import { matchesTestFilter, TEST_FILTER_OPTIONS } from '../../shared/list-filters';

@Component({
  selector: 'app-super-admin-organizations-page',
  imports: [
    RouterLink,
    Badge,
    Button,
    Select,
    TextField,
    TypeToConfirm,
    SuperAdminFilterBar,
    SuperAdminBulkBar,
  ],
  templateUrl: './super-admin-organizations.page.html',
  styleUrl: './super-admin-organizations.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SuperAdminOrganizationsPage {
  private readonly superAdminService = inject(SuperAdminService);
  private readonly snackbar = inject(SnackbarService);

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly organizations = signal<SuperAdminOrganizationRow[]>([]);

  protected readonly query = queryFilter('q', '');
  protected readonly subscription = queryFilter('subscription', '');
  protected readonly status = queryFilter('status', '');
  protected readonly tournamentsFilter = queryFilter('tournaments', '');
  protected readonly period = queryFilter<PeriodFilter>('period', 'all');
  protected readonly from = queryFilter('from', '');
  protected readonly to = queryFilter('to', '');

  protected readonly testScope = queryFilter('test', '');
  protected readonly testOptions = TEST_FILTER_OPTIONS;
  protected readonly periodOptions = PERIOD_OPTIONS;
  protected readonly subscriptionOptions: SelectOption[] = [
    { value: '', label: 'Tous les abonnements' },
    { value: 'ACTIVE', label: 'Abonnement actif' },
    { value: 'NONE', label: 'Sans abonnement' },
  ];
  protected readonly statusOptions: SelectOption[] = [
    { value: '', label: 'Tous les statuts' },
    { value: 'active', label: 'Active' },
    { value: 'suspended', label: 'Suspendue' },
  ];
  protected readonly tournamentsOptions: SelectOption[] = [
    { value: '', label: 'Avec ou sans tournoi' },
    { value: 'with', label: 'Avec tournois' },
    { value: 'without', label: 'Sans tournoi' },
  ];

  protected readonly filtered = computed(() =>
    this.organizations().filter(
      (organization) =>
        matchesText(this.query(), organization.name) &&
        (!this.subscription() || organization.subscriptionStatus === this.subscription()) &&
        (!this.status() || (organization.suspendedAt ? 'suspended' : 'active') === this.status()) &&
        (!this.tournamentsFilter() ||
          organization.tournamentsCount > 0 === (this.tournamentsFilter() === 'with')) &&
        matchesTestFilter(organization.isTest, this.testScope()) &&
        isInPeriod(organization.createdAt, this.period(), this.from(), this.to()),
    ),
  );

  protected readonly filtersActive = computed(
    () =>
      !!(
        this.query() ||
        this.subscription() ||
        this.status() ||
        this.tournamentsFilter() ||
        this.testScope() ||
        this.period() !== 'all'
      ),
  );

  // Bulk actions on the checked rows (visible ones only).
  protected readonly selection = rowSelection(() => this.filtered().map((org) => org.id));
  protected readonly bulkBusy = signal(false);
  protected readonly bulkDeleteOpen = signal(false);

  constructor() {
    void this.load();
  }

  protected async bulk(
    action: 'suspend' | 'reactivate' | 'markTest' | 'unmarkTest' | 'delete',
  ): Promise<void> {
    if (this.bulkBusy()) {
      return;
    }
    const byId = new Map(this.organizations().map((org) => [org.id, org]));
    // Only the rows the action changes (an already suspended one is skipped).
    const ids = this.selection.ids().filter((id) => {
      const org = byId.get(id);
      switch (action) {
        case 'suspend':
          return !org?.suspendedAt;
        case 'reactivate':
          return !!org?.suspendedAt;
        case 'markTest':
          return !org?.isTest;
        case 'unmarkTest':
          return !!org?.isTest;
        default:
          return true;
      }
    });
    if (ids.length === 0) {
      this.snackbar.success('Rien à changer dans la sélection.');
      return;
    }
    const service = this.superAdminService;
    const run = {
      suspend: { fn: (id: string) => service.suspendOrganization(id, true), label: 'suspendue(s)' },
      reactivate: {
        fn: (id: string) => service.reactivateOrganization(id, true),
        label: 'réactivée(s)',
      },
      markTest: {
        fn: (id: string) => service.setOrganizationTest(id, true, true),
        label: 'marquée(s) démo / test',
      },
      unmarkTest: {
        fn: (id: string) => service.setOrganizationTest(id, false, true),
        label: 'sans marquage test',
      },
      delete: {
        fn: (id: string) => service.deleteOrganization(id, 'SUPPRIMER', true),
        label: 'supprimée(s)',
      },
    }[action];
    this.bulkBusy.set(true);
    try {
      await runBulk(ids, run.fn, this.snackbar, `organisation(s) ${run.label}`);
      this.bulkDeleteOpen.set(false);
      this.selection.clear();
      await this.load(false);
    } finally {
      this.bulkBusy.set(false);
    }
  }

  private async load(showLoading = true): Promise<void> {
    this.loading.set(showLoading);
    try {
      this.organizations.set(await this.superAdminService.listOrganizations());
    } catch {
      this.errorMessage.set('Impossible de charger les organisations.');
    } finally {
      this.loading.set(false);
    }
  }

  protected resetFilters(): void {
    this.query.set('');
    this.subscription.set('');
    this.status.set('');
    this.tournamentsFilter.set('');
    this.testScope.set('');
    this.period.set('all');
    this.from.set('');
    this.to.set('');
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }
}
