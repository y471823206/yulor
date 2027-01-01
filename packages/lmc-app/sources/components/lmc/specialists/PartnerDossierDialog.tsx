/** AI Partner Dossier dialog: certification & exam record, SOUL persona, Golden One-Pager, and persistent memories. */
import * as React from 'react';
import { Linking, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    SPECIALIST_LIMITS,
    addPartnerMemoryEntry,
    removePartnerMemoryEntry,
    saveSpecialist,
    useSpecialistsStore,
    type DigitalSpecialist,
    type PartnerCertificationStatus,
} from '@/sync/apiSpecialists';
import { t } from '@/text';
import { staffNumber } from '@/utils/lmc/cyberBadge';
import { MissionBadge, MissionButton, MissionField, MissionNotice } from '../missionUi';
import { SettingsSegmentedControl } from '../settings/settingsPrimitives';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { specialistErrorText } from './specialistsModel';

type DossierTab = 'certification' | 'soul' | 'goldenPage' | 'memories';
const TABS: readonly DossierTab[] = ['certification', 'soul', 'goldenPage', 'memories'];

export function certificationStatusView(status?: PartnerCertificationStatus): { label: string; tone: 'success' | 'warning' | 'neutral' } {
    switch (status) {
        case 'certified': return { label: t('lmc.specialists.certCertified'), tone: 'success' };
        case 'probation': return { label: t('lmc.specialists.certProbation'), tone: 'warning' };
        default: return { label: t('lmc.specialists.certUncertified'), tone: 'neutral' };
    }
}

type Props = {
    specialistId: string;
    initialSpecialist: DigitalSpecialist;
    initialTab?: DossierTab;
    onOpenBadge?: () => void;
    onClose?: () => void;
};

export const PartnerDossierDialog = React.memo(function PartnerDossierDialog({
    specialistId,
    initialSpecialist,
    initialTab = 'certification',
    onOpenBadge,
    onClose,
}: Props) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tones = uiTones(theme);
    const { specialists } = useSpecialistsStore();
    const specialist = specialists.find((item) => item.id === specialistId) ?? initialSpecialist;
    const partner = specialist.partner ?? null;
    const cert = partner?.certification ?? null;
    const memories = partner?.memories ?? [];

    const [tab, setTab] = React.useState<DossierTab>(initialTab);
    const [editingDoc, setEditingDoc] = React.useState<'soul' | 'goldenPage' | null>(null);
    const [docDraft, setDocDraft] = React.useState('');
    const [savingDoc, setSavingDoc] = React.useState(false);

    const [memoryInput, setMemoryInput] = React.useState('');
    const [memoryBusy, setMemoryBusy] = React.useState(false);
    const [deletingMemId, setDeletingMemId] = React.useState<string | null>(null);

    const canEditMemories = specialist.canManage || specialist.canApprove;
    const certView = certificationStatusView(cert?.status);
    const partnerNoLabel = cert?.partnerNo || `NO.${staffNumber(specialist.id, specialist.badgeNumber)}`;

    const startEditDoc = (kind: 'soul' | 'goldenPage') => {
        setDocDraft(kind === 'soul' ? (partner?.soul ?? '') : (partner?.goldenPage ?? ''));
        setEditingDoc(kind);
    };

    const saveDoc = async () => {
        if (!editingDoc || savingDoc) return;
        setSavingDoc(true);
        try {
            await saveSpecialist(specialist.id, {
                partner: {
                    ...(partner ?? {}),
                    [editingDoc]: docDraft.trim(),
                },
            });
            showToast(t('lmc.specialists.saved'), 'success');
            setEditingDoc(null);
        } catch (err) {
            showToast(specialistErrorText(err), 'error');
        }
        setSavingDoc(false);
    };

    const handleAddMemory = async () => {
        const text = memoryInput.trim();
        if (!text || memoryBusy) return;
        setMemoryBusy(true);
        try {
            await addPartnerMemoryEntry(specialist.id, text);
            setMemoryInput('');
            showToast(t('lmc.specialists.memoryAdded'), 'success');
        } catch (err) {
            showToast(specialistErrorText(err), 'error');
        }
        setMemoryBusy(false);
    };

    const handleDeleteMemory = async (memoryId: string) => {
        if (deletingMemId) return;
        setDeletingMemId(memoryId);
        try {
            await removePartnerMemoryEntry(specialist.id, memoryId);
            showToast(t('lmc.specialists.memoryDeleted'), 'success');
        } catch (err) {
            showToast(specialistErrorText(err), 'error');
        }
        setDeletingMemId(null);
    };

    const openReportUrl = (url: string) => {
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            window.open(url, '_blank', 'noopener,noreferrer');
        } else {
            void Linking.openURL(url);
        }
    };

    const renderDocPane = (kind: 'soul' | 'goldenPage') => {
        const content = kind === 'soul' ? (partner?.soul ?? '') : (partner?.goldenPage ?? '');
        const isEditing = editingDoc === kind;
        const emptyHint = kind === 'soul' ? t('lmc.specialists.soulEmpty') : t('lmc.specialists.goldenPageEmpty');
        if (isEditing) {
            return (
                <View style={{ gap: 12 }}>
                    <MissionField
                        testID={`partner-doc-editor-${kind}`}
                        label={kind === 'soul' ? t('lmc.specialists.tabSoul') : t('lmc.specialists.tabGoldenPage')}
                        value={docDraft}
                        onChangeText={setDocDraft}
                        maxLength={SPECIALIST_LIMITS.partnerDoc}
                        multiline
                        style={{ minHeight: 320, lineHeight: 20, textAlignVertical: 'top' }}
                    />
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                        <MissionButton label={t('common.cancel')} disabled={savingDoc} onPress={() => setEditingDoc(null)} />
                        <MissionButton kind="primary" label={t('common.save')} busy={savingDoc} onPress={() => void saveDoc()} />
                    </View>
                </View>
            );
        }
        return (
            <View style={{ gap: 12 }}>
                {specialist.canManage ? (
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                        <MissionButton icon="create-outline" label={t('lmc.specialists.edit')} onPress={() => startEditDoc(kind)} />
                    </View>
                ) : null}
                {content ? (
                    <View style={{ padding: 14, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                        <Text selectable style={{ ...uiFont.bodySm, lineHeight: 22, color: theme.colors.text, ...Typography.default() }}>
                            {content}
                        </Text>
                    </View>
                ) : (
                    <MissionNotice icon="document-text-outline">{emptyHint}</MissionNotice>
                )}
            </View>
        );
    };

    return (
        <UtilityDialog
            title={`${specialist.name} · ${t('lmc.specialists.dossierTitle')}`}
            onClose={onClose}
            maxWidth={780}
            testID="partner-dossier-dialog"
        >
            <ScrollView style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 16 }}>
                {/* Header Summary */}
                <View style={{ gap: 8, paddingBottom: 14, borderBottomWidth: 1, borderColor: colors.border }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <MissionBadge label={partnerNoLabel} tone="neutral" />
                            <MissionBadge label={certView.label} tone={certView.tone} />
                            {cert?.grade ? (
                                <MissionBadge
                                    label={cert.gradeLabel ? `${cert.grade} · ${cert.gradeLabel}` : `${t('lmc.specialists.certGrade')} ${cert.grade}`}
                                    tone={cert.grade.startsWith('S') || cert.grade.startsWith('A') ? 'success' : 'accent'}
                                />
                            ) : null}
                            {partner?.source ? <MissionBadge label={`source: ${partner.source}`} tone="neutral" /> : null}
                        </View>
                        {onOpenBadge ? (
                            <MissionButton icon="id-card-outline" label={t('lmc.specialists.viewCertificate')} onPress={onOpenBadge} />
                        ) : null}
                    </View>
                    {partner?.slogan ? (
                        <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            「{partner.slogan}」
                        </Text>
                    ) : null}
                    {partner?.epigraph ? (
                        <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                            {partner.epigraph}
                        </Text>
                    ) : null}
                </View>

                <SettingsSegmentedControl
                    options={TABS.map((key) => ({
                        value: key,
                        label: key === 'certification'
                            ? t('lmc.specialists.tabCertification')
                            : key === 'soul'
                                ? t('lmc.specialists.tabSoul')
                                : key === 'goldenPage'
                                    ? t('lmc.specialists.tabGoldenPage')
                                    : `${t('lmc.specialists.tabMemories')} (${memories.length})`,
                    }))}
                    value={tab}
                    onChange={(next) => { setEditingDoc(null); setTab(next); }}
                />

                {tab === 'certification' ? (
                    <View style={{ gap: 14 }}>
                        {!cert ? (
                            <MissionNotice icon="ribbon-outline">{t('lmc.specialists.certEmpty')}</MissionNotice>
                        ) : (
                            <>
                                <View style={{ padding: 14, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle, gap: 8 }}>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                        <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {t('lmc.specialists.certHeader')} · {partnerNoLabel}
                                        </Text>
                                        {cert.certifiedAt ? (
                                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                                {cert.certifiedAt}
                                            </Text>
                                        ) : null}
                                    </View>
                                    {cert.ownerVerdict ? (
                                        <Text style={{ ...uiFont.bodySm, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                            {t('lmc.specialists.ownerVerdict')}：{cert.ownerVerdict}
                                        </Text>
                                    ) : null}
                                    {cert.gradeNote ? (
                                        <Text selectable style={{ ...uiFont.bodySm, lineHeight: 21, color: theme.colors.text, ...Typography.default() }}>
                                            {cert.gradeNote}
                                        </Text>
                                    ) : null}
                                    {cert.reportUrl ? (
                                        <View style={{ flexDirection: 'row', justifyContent: 'flex-start', paddingTop: 4 }}>
                                            <MissionButton icon="open-outline" label={t('lmc.specialists.openExamReport')} onPress={() => openReportUrl(cert.reportUrl!)} />
                                        </View>
                                    ) : null}
                                </View>

                                {cert.exam ? (
                                    <View style={{ padding: 14, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, gap: 10 }}>
                                        <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                            {cert.exam.title}
                                        </Text>
                                        {cert.exam.method ? (
                                            <Text style={{ ...uiFont.caption, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() }}>
                                                {cert.exam.method}
                                            </Text>
                                        ) : null}
                                        {cert.exam.withoutPartnerVerdict ? (
                                            <View style={{ padding: 10, borderRadius: uiRadius.control, backgroundColor: tones.warning.bg, borderWidth: 1, borderColor: tones.warning.border, gap: 4 }}>
                                                <Text style={{ ...uiFont.caption, color: tones.warning.fg, ...Typography.default('semiBold') }}>
                                                    {t('lmc.specialists.examWithoutPartner')}
                                                </Text>
                                                <Text style={{ ...uiFont.caption, lineHeight: 19, color: theme.colors.text, ...Typography.default() }}>
                                                    {cert.exam.withoutPartnerVerdict}
                                                </Text>
                                            </View>
                                        ) : null}
                                        {cert.exam.withPartnerVerdict ? (
                                            <View style={{ padding: 10, borderRadius: uiRadius.control, backgroundColor: colors.brandSoft, borderWidth: 1, borderColor: colors.border, gap: 4 }}>
                                                <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>
                                                    {t('lmc.specialists.examWithPartner')}
                                                </Text>
                                                <Text style={{ ...uiFont.caption, lineHeight: 19, color: theme.colors.text, ...Typography.default() }}>
                                                    {cert.exam.withPartnerVerdict}
                                                </Text>
                                            </View>
                                        ) : null}
                                        {cert.exam.highlights && cert.exam.highlights.length > 0 ? (
                                            <View style={{ gap: 6 }}>
                                                {cert.exam.highlights.map((item, idx) => (
                                                    <View key={idx} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
                                                        <Ionicons name="checkmark-circle-outline" size={14} color={colors.brandInk} style={{ marginTop: 2 }} />
                                                        <Text style={{ flex: 1, ...uiFont.caption, lineHeight: 19, color: theme.colors.text, ...Typography.default() }}>
                                                            {item}
                                                        </Text>
                                                    </View>
                                                ))}
                                            </View>
                                        ) : null}
                                    </View>
                                ) : null}
                            </>
                        )}
                    </View>
                ) : null}

                {tab === 'soul' ? renderDocPane('soul') : null}
                {tab === 'goldenPage' ? renderDocPane('goldenPage') : null}

                {tab === 'memories' ? (
                    <View style={{ gap: 12 }}>
                        {canEditMemories ? (
                            <View style={{ gap: 8 }}>
                                <MissionField
                                    testID="partner-memory-input"
                                    label={t('lmc.specialists.memoryAddLabel')}
                                    placeholder={t('lmc.specialists.memoryPlaceholder')}
                                    value={memoryInput}
                                    onChangeText={setMemoryInput}
                                    maxLength={SPECIALIST_LIMITS.partnerMemory}
                                    multiline
                                    style={{ minHeight: 56, textAlignVertical: 'top' }}
                                />
                                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                                    <MissionButton
                                        testID="partner-memory-add"
                                        kind="primary"
                                        icon="add"
                                        label={t('lmc.specialists.memoryAddBtn')}
                                        busy={memoryBusy}
                                        disabled={!memoryInput.trim() || memoryBusy}
                                        onPress={() => void handleAddMemory()}
                                    />
                                </View>
                            </View>
                        ) : null}
                        {memories.length === 0 ? (
                            <MissionNotice icon="book-outline">{t('lmc.specialists.memoryEmpty')}</MissionNotice>
                        ) : (
                            <View style={{ gap: 8 }}>
                                {memories.map((entry) => (
                                    <View
                                        key={entry.id}
                                        testID={`partner-memory-${entry.id}`}
                                        style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}
                                    >
                                        <Text selectable style={{ flex: 1, ...uiFont.bodySm, lineHeight: 20, color: theme.colors.text, ...Typography.default() }}>
                                            {entry.text}
                                        </Text>
                                        {canEditMemories ? (
                                            <Pressable
                                                accessibilityRole="button"
                                                accessibilityLabel={t('lmc.specialists.memoryForget')}
                                                disabled={deletingMemId === entry.id}
                                                onPress={() => void handleDeleteMemory(entry.id)}
                                                style={({ pressed }) => ({ paddingHorizontal: 8, paddingVertical: 4, borderRadius: uiRadius.control, opacity: pressed || deletingMemId === entry.id ? 0.5 : 1 })}
                                            >
                                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                    {t('lmc.specialists.memoryForget')}
                                                </Text>
                                            </Pressable>
                                        ) : null}
                                    </View>
                                ))}
                            </View>
                        )}
                    </View>
                ) : null}
            </ScrollView>
        </UtilityDialog>
    );
});

export function openPartnerDossier(
    specialist: DigitalSpecialist,
    options?: { initialTab?: DossierTab; onOpenBadge?: () => void },
): void {
    Modal.show({
        component: PartnerDossierDialog,
        props: {
            specialistId: specialist.id,
            initialSpecialist: specialist,
            initialTab: options?.initialTab ?? 'certification',
            onOpenBadge: options?.onOpenBadge,
        },
        closeOnBackdrop: true,
    });
}
