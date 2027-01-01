/** What a badge says, from each of the three records a cyber employee is kept in. */
import type { BriefingDigitalStaff } from '@/sync/apiBriefings';
import type { DigitalSpecialist, LiveReadingRoomSpecialist, PartnerCertificationStatus, SpecialistAccessScope, SpecialistTriggerKind } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';

export type BadgeTone = 'active' | 'scheduled' | 'attention' | 'idle';
export interface CyberBadge {
    id: string;
    badgeNumber?: number | null;
    partnerNo?: string | null;
    certificationStatus?: PartnerCertificationStatus;
    grade?: string | null;
    gradeLabel?: string | null;
    slogan?: string | null;
    accessScope?: SpecialistAccessScope;
    name: string;
    role: string;
    avatarUrl?: string | null;
    /** Under the name, in capitals. */
    subtitle: string;
    status: { tone: BadgeTone; label: string };
    facts: { label: string; value: string }[];
}

const SUBTITLE = 'YULOR · AI PARTNER';

const orders = (kinds: SpecialistTriggerKind[]) => kinds.map(triggerLabel).join(' / ');
const filled = (facts: CyberBadge['facts']) => facts.filter((fact) => fact.value.trim());
const scopeFact = (scope?: SpecialistAccessScope): CyberBadge['facts'][number] | null =>
    scope ? { label: t('lmc.specialists.accessScope'), value: scope === 'exclusive' ? t('lmc.specialists.scopeExclusive') : t('lmc.specialists.scopePublic') } : null;

export function badgeOfStaff(member: BriefingDigitalStaff, statusLabel: string): CyberBadge {
    const scope = member.accessScope;
    return {
        id: member.id,
        ...(typeof member.badgeNumber === 'number' ? { badgeNumber: member.badgeNumber } : {}),
        ...(scope ? { accessScope: scope } : {}),
        name: member.name, role: member.role, avatarUrl: member.avatarUrl, subtitle: SUBTITLE,
        status: { tone: member.status, label: statusLabel },
        facts: filled([
            ...(scopeFact(scope) ? [scopeFact(scope)!] : []),
            { label: t('lmc.staffBadge.duty'), value: member.duty },
            { label: t('lmc.staffBadge.output'), value: [member.metricValue, member.metricUnit].filter(Boolean).join(' ') },
        ]),
    };
}

export function badgeOfLive(item: LiveReadingRoomSpecialist, statusLabel: string): CyberBadge {
    const kinds = (['manual', 'schedule', 'webhook'] as const).filter((kind) => item.triggers?.[kind]);
    const scope = item.accessScope;
    const ps = item.partnerSummary;
    const certText = ps?.grade
        ? (ps.gradeLabel ? `${ps.grade} · ${ps.gradeLabel}` : ps.grade)
        : (ps?.gradeLabel || '');
    return {
        id: item.id,
        ...(typeof item.badgeNumber === 'number' ? { badgeNumber: item.badgeNumber } : {}),
        ...(ps?.partnerNo ? { partnerNo: ps.partnerNo } : {}),
        ...(ps?.certificationStatus ? { certificationStatus: ps.certificationStatus } : {}),
        ...(ps?.grade ? { grade: ps.grade } : {}),
        ...(ps?.gradeLabel ? { gradeLabel: ps.gradeLabel } : {}),
        ...(ps?.slogan ? { slogan: ps.slogan } : {}),
        ...(scope ? { accessScope: scope } : {}),
        name: item.name, role: item.role, avatarUrl: item.avatarUrl, subtitle: SUBTITLE,
        status: { tone: item.status === 'needs_approval' ? 'attention' : item.status === 'standby' ? 'idle' : item.status, label: statusLabel },
        facts: filled([
            ...(certText ? [{ label: t('lmc.specialists.certGrade'), value: certText }] : []),
            ...(ps?.slogan ? [{ label: 'Slogan', value: ps.slogan }] : []),
            ...(scopeFact(scope) ? [scopeFact(scope)!] : []),
            { label: t('lmc.staffBadge.duty'), value: item.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: item.runs7d, done: item.completed7d }) },
        ]),
    };
}

export function badgeOfSpecialist(specialist: DigitalSpecialist, status: CyberBadge['status'], kinds: SpecialistTriggerKind[]): CyberBadge {
    const scope: SpecialistAccessScope = specialist.accessScope ?? (specialist.audience?.mode === 'targeted' ? 'exclusive' : 'public');
    const cert = specialist.partner?.certification ?? null;
    const certText = cert?.grade
        ? (cert.gradeLabel ? `${cert.grade} · ${cert.gradeLabel}` : cert.grade)
        : (cert?.gradeLabel || '');
    return {
        id: specialist.id,
        ...(typeof specialist.badgeNumber === 'number' ? { badgeNumber: specialist.badgeNumber } : {}),
        ...(cert?.partnerNo ? { partnerNo: cert.partnerNo } : {}),
        ...(cert?.status ? { certificationStatus: cert.status } : {}),
        ...(cert?.grade ? { grade: cert.grade } : {}),
        ...(cert?.gradeLabel ? { gradeLabel: cert.gradeLabel } : {}),
        ...(specialist.partner?.slogan ? { slogan: specialist.partner.slogan } : {}),
        accessScope: scope,
        name: specialist.name, role: specialist.role, avatarUrl: specialist.avatarUrl, subtitle: SUBTITLE, status,
        facts: filled([
            ...(certText ? [{ label: t('lmc.specialists.certGrade'), value: certText }] : []),
            ...(specialist.partner?.slogan ? [{ label: 'Slogan', value: specialist.partner.slogan }] : []),
            scopeFact(scope)!,
            { label: t('lmc.staffBadge.duty'), value: specialist.duty },
            { label: t('lmc.staffBadge.orders'), value: orders(kinds) },
            { label: t('lmc.staffBadge.owner'), value: specialist.ownerName },
            { label: t('lmc.staffBadge.week'), value: t('lmc.specialists.weekStats', { runs: specialist.stats.runs7d, done: specialist.stats.completed7d }) },
        ]),
    };
}
