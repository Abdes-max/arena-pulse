import { ChangeDetectionStrategy, Component, inject, signal } from '@angular/core';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Badge, Button, Select, TextField, TypeToConfirm } from 'design-system';
import { SuperAdminService } from '../../core/super-admin.service';
import { SuperAdminOrganizationDetail } from '../../core/models';
import { publicTournamentUrl } from '../../shared/list-filters';

@Component({
  selector: 'app-super-admin-organization-detail-page',
  imports: [RouterLink, Badge, Button, Select, TextField, TypeToConfirm],
  templateUrl: './super-admin-organization-detail.page.html',
  styleUrl: './super-admin-organization-detail.page.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SuperAdminOrganizationDetailPage {
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly superAdminService = inject(SuperAdminService);

  private readonly organizationId = this.route.snapshot.paramMap.get('organizationId')!;

  protected readonly loading = signal(true);
  protected readonly errorMessage = signal<string | null>(null);
  protected readonly organization = signal<SuperAdminOrganizationDetail | null>(null);
  protected readonly toggling = signal(false);

  // Danger zone: collapsed by default, same in-page-reveal pattern as
  // feat/171's account-deletion pages -- no modal dialog exists in this
  // app.
  protected readonly dangerZoneOpen = signal(false);
  protected readonly deleting = signal(false);

  // Edits: a refusal (last admin...) shows in the feedback snackbar, the
  // page stays as it is.
  protected readonly editingName = signal(false);
  protected readonly nameDraft = signal('');
  protected readonly savingName = signal(false);
  protected readonly memberBusy = signal<string | null>(null);
  protected readonly confirmRemoveId = signal<string | null>(null);
  protected readonly roleOptions = [
    { value: 'ORG_ADMIN', label: 'Administrateur' },
    { value: 'ORG_MEMBER', label: 'Membre' },
  ];

  constructor() {
    void this.load();
  }

  protected startRename(): void {
    this.nameDraft.set(this.organization()?.name ?? '');
    this.editingName.set(true);
  }

  protected cancelRename(): void {
    this.editingName.set(false);
  }

  protected async saveName(): Promise<void> {
    const name = this.nameDraft().trim();
    if (!name || this.savingName()) {
      return;
    }
    this.savingName.set(true);
    try {
      const result = await this.superAdminService.renameOrganization(this.organizationId, name);
      this.organization.update((org) => (org ? { ...org, name: result.name } : org));
      this.editingName.set(false);
    } catch {
      // Shown by the feedback snackbar.
    } finally {
      this.savingName.set(false);
    }
  }

  protected async changeRole(memberId: string, role: string): Promise<void> {
    const previous = this.organization()?.members.find((m) => m.id === memberId)?.role;
    if ((role !== 'ORG_ADMIN' && role !== 'ORG_MEMBER') || !previous || previous === role) {
      return;
    }
    // Shown right away; put back if the API refuses (message in the
    // feedback snackbar) -- the select's value then really changes, so it
    // follows.
    this.setMemberRole(memberId, role);
    this.memberBusy.set(memberId);
    try {
      await this.superAdminService.changeMemberRole(this.organizationId, memberId, role);
    } catch {
      this.setMemberRole(memberId, previous);
    } finally {
      this.memberBusy.set(null);
    }
  }

  private setMemberRole(memberId: string, role: 'ORG_ADMIN' | 'ORG_MEMBER'): void {
    this.organization.update((org) =>
      org
        ? { ...org, members: org.members.map((m) => (m.id === memberId ? { ...m, role } : m)) }
        : org,
    );
  }

  protected askRemove(memberId: string): void {
    this.confirmRemoveId.set(memberId);
  }

  protected cancelRemove(): void {
    this.confirmRemoveId.set(null);
  }

  protected async removeMember(memberId: string): Promise<void> {
    this.memberBusy.set(memberId);
    try {
      await this.superAdminService.removeMember(this.organizationId, memberId);
      this.organization.update((org) =>
        org ? { ...org, members: org.members.filter((m) => m.id !== memberId) } : org,
      );
      this.confirmRemoveId.set(null);
    } catch {
      // Shown by the feedback snackbar.
    } finally {
      this.memberBusy.set(null);
    }
  }

  private async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.organization.set(await this.superAdminService.getOrganization(this.organizationId));
    } catch {
      this.errorMessage.set('Impossible de charger cette organisation.');
    } finally {
      this.loading.set(false);
    }
  }

  protected async suspend(): Promise<void> {
    if (this.toggling()) {
      return;
    }
    this.toggling.set(true);
    try {
      await this.superAdminService.suspendOrganization(this.organizationId);
      await this.load();
    } catch {
      this.errorMessage.set('Impossible de suspendre cette organisation.');
    } finally {
      this.toggling.set(false);
    }
  }

  protected async reactivate(): Promise<void> {
    if (this.toggling()) {
      return;
    }
    this.toggling.set(true);
    try {
      await this.superAdminService.reactivateOrganization(this.organizationId);
      await this.load();
    } catch {
      this.errorMessage.set('Impossible de réactiver cette organisation.');
    } finally {
      this.toggling.set(false);
    }
  }

  protected async setTest(isTest: boolean): Promise<void> {
    if (this.toggling()) {
      return;
    }
    this.toggling.set(true);
    try {
      await this.superAdminService.setOrganizationTest(this.organizationId, isTest);
      await this.load();
    } catch {
      this.errorMessage.set('Impossible de modifier le marquage test de cette organisation.');
    } finally {
      this.toggling.set(false);
    }
  }

  protected publicUrl(slug: string): string {
    return publicTournamentUrl(slug);
  }

  protected openDangerZone(): void {
    this.dangerZoneOpen.set(true);
  }

  protected cancelDeletion(): void {
    this.dangerZoneOpen.set(false);
    this.errorMessage.set(null);
  }

  protected async deleteOrganization(): Promise<void> {
    if (this.deleting()) {
      return;
    }
    this.deleting.set(true);
    this.errorMessage.set(null);
    try {
      // ap-type-to-confirm only emits (confirm) once the user has typed its
      // confirmWord (default "SUPPRIMER") -- safe to send literally here.
      await this.superAdminService.deleteOrganization(this.organizationId, 'SUPPRIMER');
      await this.router.navigate(['/super-admin/organizations']);
    } catch {
      this.errorMessage.set('Impossible de supprimer cette organisation.');
    } finally {
      this.deleting.set(false);
    }
  }
}
