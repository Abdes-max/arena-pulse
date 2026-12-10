import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Badge, Button, Select, SelectOption, TextField, TypeToConfirm } from 'design-system';
import { SuperAdminService } from '../../core/super-admin.service';
import { SuperAdminUserRow } from '../../core/models';
import { SnackbarService } from '../../../core/snackbar.service';
import { SuperAdminBulkBar } from '../../shared/bulk-bar';
import { SuperAdminFilterBar } from '../../shared/filter-bar';
import { rowSelection } from '../../shared/row-selection';
import { runBulk } from '../../shared/run-bulk';
import { isInPeriod, matchesText, PERIOD_OPTIONS, PeriodFilter } from '../../shared/list-filters';
import { queryFilter } from '../../shared/query-filter';
import { matchesTestFilter, TEST_FILTER_OPTIONS } from '../../shared/list-filters';

@Component({
  selector: 'app-super-admin-users-page',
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
  templateUrl: './super-admin-users.page.html',
  styleUrl: './super-admin-users.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SuperAdminUsersPage {
  private readonly superAdminService = inject(SuperAdminService);
  private readonly snackbar = inject(SnackbarService);

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly users = signal<SuperAdminUserRow[]>([]);
  protected readonly verifying = signal<string | null>(null);

  // Which row has its inline "type SUPPRIMER to confirm" open -- same
  // one-at-a-time pattern as super-admin-payments.page's annotatingId.
  protected readonly deletingUserId = signal<string | null>(null);
  protected readonly deleting = signal(false);
  // Kept separate from errorMessage (used for the page-level load failure,
  // which replaces the whole table when set) so a delete failure can be
  // shown inline, next to the row, without hiding everything else.
  protected readonly deleteErrorMessage = signal<string | null>(null);

  // Inline edit of one row at a time (name, first name, login email).
  protected readonly editingUserId = signal<string | null>(null);
  protected readonly draft = signal({ firstName: '', lastName: '', email: '' });
  protected readonly saving = signal(false);
  protected readonly editNotice = signal<string | null>(null);

  protected readonly query = queryFilter('q', '');
  protected readonly verification = queryFilter('verification', '');
  protected readonly organizationsFilter = queryFilter('organizations', '');
  protected readonly period = queryFilter<PeriodFilter>('period', 'all');
  protected readonly from = queryFilter('from', '');
  protected readonly to = queryFilter('to', '');

  protected readonly testScope = queryFilter('test', '');
  protected readonly testOptions = TEST_FILTER_OPTIONS;
  protected readonly periodOptions = PERIOD_OPTIONS;
  protected readonly verificationOptions: SelectOption[] = [
    { value: '', label: 'Vérifiés ou non' },
    { value: 'verified', label: 'Vérifié' },
    { value: 'unverified', label: 'Non vérifié' },
  ];
  protected readonly organizationsOptions: SelectOption[] = [
    { value: '', label: 'Avec ou sans organisation' },
    { value: 'with', label: 'Avec organisation' },
    { value: 'without', label: 'Sans organisation' },
  ];

  protected readonly filtered = computed(() =>
    this.users().filter(
      (user) =>
        matchesText(
          this.query(),
          user.firstName,
          user.lastName,
          user.email,
          ...user.organizations.map((org) => org.name),
        ) &&
        (!this.verification() || !!user.emailVerifiedAt === (this.verification() === 'verified')) &&
        (!this.organizationsFilter() ||
          user.organizations.length > 0 === (this.organizationsFilter() === 'with')) &&
        matchesTestFilter(user.isTest, this.testScope()) &&
        isInPeriod(user.createdAt, this.period(), this.from(), this.to()),
    ),
  );

  protected readonly filtersActive = computed(
    () =>
      !!(
        this.query() ||
        this.verification() ||
        this.organizationsFilter() ||
        this.testScope() ||
        this.period() !== 'all'
      ),
  );

  // Bulk actions on the checked rows (visible ones only).
  protected readonly selection = rowSelection(() => this.filtered().map((user) => user.id));
  protected readonly bulkBusy = signal(false);
  protected readonly bulkDeleteOpen = signal(false);

  constructor() {
    void this.load();
  }

  protected async bulkVerify(): Promise<void> {
    const unverified = new Set(
      this.users()
        .filter((u) => !u.emailVerifiedAt)
        .map((u) => u.id),
    );
    const ids = this.selection.ids().filter((id) => unverified.has(id));
    if (ids.length === 0) {
      this.snackbar.success('Tous les comptes sélectionnés sont déjà vérifiés.');
      return;
    }
    await this.runBulk(
      ids,
      (id) => this.superAdminService.verifyUserEmail(id, true),
      'e-mail(s) vérifié(s)',
    );
  }

  protected async bulkDelete(): Promise<void> {
    await this.runBulk(
      this.selection.ids(),
      (id) => this.superAdminService.deleteUser(id, 'SUPPRIMER', true),
      'compte(s) supprimé(s)',
    );
    this.bulkDeleteOpen.set(false);
  }

  private async runBulk(
    ids: string[],
    action: (id: string) => Promise<unknown>,
    doneLabel: string,
  ): Promise<void> {
    if (this.bulkBusy()) {
      return;
    }
    this.bulkBusy.set(true);
    try {
      await runBulk(ids, action, this.snackbar, doneLabel);
      this.selection.clear();
      // Reloaded: a deleted account can take its organizations with it.
      this.users.set(await this.superAdminService.listUsers());
    } catch {
      this.errorMessage.set('Impossible de recharger les comptes.');
    } finally {
      this.bulkBusy.set(false);
    }
  }

  protected resetFilters(): void {
    this.query.set('');
    this.verification.set('');
    this.organizationsFilter.set('');
    this.testScope.set('');
    this.period.set('all');
    this.from.set('');
    this.to.set('');
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.users.set(await this.superAdminService.listUsers());
    } catch {
      this.errorMessage.set('Impossible de charger les comptes.');
    } finally {
      this.loading.set(false);
    }
  }

  protected async verifyEmail(user: SuperAdminUserRow): Promise<void> {
    if (this.verifying()) {
      return;
    }
    this.verifying.set(user.id);
    try {
      await this.superAdminService.verifyUserEmail(user.id);
      this.users.update((users) =>
        users.map((u) =>
          u.id === user.id ? { ...u, emailVerifiedAt: new Date().toISOString() } : u,
        ),
      );
    } catch {
      this.errorMessage.set("Impossible de vérifier l'email de ce compte.");
    } finally {
      this.verifying.set(null);
    }
  }

  protected startEditing(user: SuperAdminUserRow): void {
    this.deletingUserId.set(null);
    this.editNotice.set(null);
    this.draft.set({ firstName: user.firstName, lastName: user.lastName, email: user.email });
    this.editingUserId.set(user.id);
  }

  protected cancelEditing(): void {
    this.editingUserId.set(null);
  }

  protected setDraft(field: 'firstName' | 'lastName' | 'email', value: string): void {
    this.draft.update((draft) => ({ ...draft, [field]: value }));
  }

  protected draftValid(): boolean {
    const { firstName, lastName, email } = this.draft();
    return !!firstName.trim() && !!lastName.trim() && /^\S+@\S+\.\S+$/.test(email.trim());
  }

  protected async saveUser(user: SuperAdminUserRow): Promise<void> {
    if (this.saving() || !this.draftValid()) {
      return;
    }
    const draft = this.draft();
    const changes: { firstName?: string; lastName?: string; email?: string } = {};
    if (draft.firstName.trim() !== user.firstName) changes.firstName = draft.firstName.trim();
    if (draft.lastName.trim() !== user.lastName) changes.lastName = draft.lastName.trim();
    if (draft.email.trim() !== user.email) changes.email = draft.email.trim();
    if (Object.keys(changes).length === 0) {
      this.editingUserId.set(null);
      return;
    }
    this.saving.set(true);
    try {
      const updated = await this.superAdminService.updateUser(user.id, changes);
      this.users.update((users) => users.map((u) => (u.id === user.id ? { ...u, ...updated } : u)));
      this.editingUserId.set(null);
      this.editNotice.set(
        changes.email
          ? `E-mail de ${updated.firstName} ${updated.lastName} changé : un lien de vérification a été envoyé à ${updated.email}. La connexion attend sa validation (ou « Vérifier l'email »).`
          : null,
      );
    } catch {
      // The API's message (email already used...) shows in the feedback snackbar.
    } finally {
      this.saving.set(false);
    }
  }

  protected roleLabel(role: string): string {
    return role === 'ORG_ADMIN' ? 'admin' : 'membre';
  }

  protected startDeleting(user: SuperAdminUserRow): void {
    this.editingUserId.set(null);
    this.deletingUserId.set(user.id);
    this.deleteErrorMessage.set(null);
  }

  protected cancelDeleting(): void {
    this.deletingUserId.set(null);
    this.deleteErrorMessage.set(null);
  }

  protected async deleteUser(user: SuperAdminUserRow): Promise<void> {
    if (this.deleting()) {
      return;
    }
    this.deleting.set(true);
    this.deleteErrorMessage.set(null);
    try {
      // ap-type-to-confirm only emits (confirm) once the user has typed its
      // confirmWord (default "SUPPRIMER") -- safe to send literally here.
      await this.superAdminService.deleteUser(user.id, 'SUPPRIMER');
      this.users.update((users) => users.filter((u) => u.id !== user.id));
      this.deletingUserId.set(null);
    } catch {
      this.deleteErrorMessage.set(
        `Impossible de supprimer ce compte : c'est peut-être la seule personne administratrice d'une organisation ayant d'autres membres.`,
      );
    } finally {
      this.deleting.set(false);
    }
  }

  protected formatDate(iso: string): string {
    return new Date(iso).toLocaleDateString('fr-FR', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    });
  }
}
