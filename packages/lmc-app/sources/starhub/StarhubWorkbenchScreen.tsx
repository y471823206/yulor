import * as React from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { ExecutiveLounge } from '@/components/lmc/briefings/ExecutiveLounge';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useStarhubPortalConfig } from './portalConfig';

/**
 * Replaces the Executive Desk (/briefings) with the StarHub Workbench for
 * administrator accounts only. Non-admin users never see or reach the
 * workbench (also enforced fail-closed on the backend).
 */
export const StarhubWorkbenchScreen = React.memo(function StarhubWorkbenchScreen() {
    const { theme } = useUnistyles();
    const account = useCurrentLmcAccount();
    const isAdmin = account.role === 'admin';
    const { config } = useStarhubPortalConfig();
    const [showNativeBriefings, setShowNativeBriefings] = React.useState(false);
    const [reloadKey, setReloadKey] = React.useState(0);

    // Non-admin accounts never see the StarHub Workbench.
    if (!isAdmin) {
        return <ExecutiveLounge />;
    }

    if (showNativeBriefings) {
        return (
            <View style={{ flex: 1, position: 'relative' }}>
                <ExecutiveLounge />
                <View style={{ position: 'absolute', top: 12, right: 16, zIndex: 30 }}>
                    <Pressable
                        testID="starhub-back-to-workbench"
                        onPress={() => setShowNativeBriefings(false)}
                        style={({ pressed }) => ({
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderRadius: 999,
                            backgroundColor: theme.dark ? 'rgba(15,23,42,0.86)' : 'rgba(255,255,255,0.92)',
                            borderWidth: 1,
                            borderColor: theme.dark ? 'rgba(148,163,184,0.32)' : 'rgba(15,23,42,0.14)',
                            opacity: pressed ? 0.7 : 1,
                        })}
                    >
                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>回到星枢工作台</Text>
                    </Pressable>
                </View>
            </View>
        );
    }

    const workbenchUrl = config.workbenchUrl || '/starhub-workbench/';
    const resolvedUrl = Platform.OS === 'web'
        ? `${window.location.origin}${workbenchUrl.startsWith('/') ? '' : '/'}${workbenchUrl}`
        : workbenchUrl;

    if (Platform.OS !== 'web') {
        return (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: theme.colors.surface }}>
                <Text style={{ fontSize: 18, fontWeight: '600', color: theme.colors.text, marginBottom: 10 }}>
                    星枢工作台（仅管理员）
                </Text>
                <Text style={{ fontSize: 14, color: theme.colors.textSecondary, textAlign: 'center', marginBottom: 20 }}>
                    请在网页端打开星枢工作台，或切换到原 Yulor 决策台。
                </Text>
                <View style={{ flexDirection: 'row', gap: 10 }}>
                    <Pressable
                        onPress={() => void Linking.openURL(resolvedUrl)}
                        style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: theme.colors.text }}
                    >
                        <Text style={{ color: theme.colors.surface, fontWeight: '600', fontSize: 14 }}>打开工作台</Text>
                    </Pressable>
                    <Pressable
                        onPress={() => setShowNativeBriefings(true)}
                        style={{ paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: theme.colors.divider }}
                    >
                        <Text style={{ color: theme.colors.text, fontWeight: '500', fontSize: 14 }}>原决策台</Text>
                    </Pressable>
                </View>
            </View>
        );
    }

    return (
        <View style={{ flex: 1, position: 'relative', backgroundColor: theme.colors.surface }}>
            <iframe
                key={`${resolvedUrl}#${reloadKey}`}
                src={resolvedUrl}
                title="星枢工作台"
                style={{
                    width: '100%',
                    height: '100%',
                    border: 'none',
                    display: 'block',
                    backgroundColor: 'transparent',
                }}
            />
            <View
                style={{
                    position: 'absolute',
                    top: 12,
                    right: 16,
                    flexDirection: 'row',
                    gap: 8,
                    zIndex: 20,
                }}
            >
                <Pressable
                    testID="starhub-workbench-refresh"
                    onPress={() => setReloadKey((n) => n + 1)}
                    style={({ pressed }) => ({
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        backgroundColor: theme.dark ? 'rgba(15,23,42,0.78)' : 'rgba(255,255,255,0.88)',
                        borderWidth: 1,
                        borderColor: theme.dark ? 'rgba(148,163,184,0.28)' : 'rgba(15,23,42,0.12)',
                        opacity: pressed ? 0.7 : 1,
                    })}
                >
                    <Text style={{ fontSize: 12, fontWeight: '500', color: theme.colors.text }}>刷新</Text>
                </Pressable>
                <Pressable
                    testID="starhub-workbench-native-toggle"
                    onPress={() => setShowNativeBriefings(true)}
                    style={({ pressed }) => ({
                        paddingHorizontal: 10,
                        paddingVertical: 6,
                        borderRadius: 999,
                        backgroundColor: theme.dark ? 'rgba(15,23,42,0.78)' : 'rgba(255,255,255,0.88)',
                        borderWidth: 1,
                        borderColor: theme.dark ? 'rgba(148,163,184,0.28)' : 'rgba(15,23,42,0.12)',
                        opacity: pressed ? 0.7 : 1,
                    })}
                >
                    <Text style={{ fontSize: 12, fontWeight: '500', color: theme.colors.text }}>原决策台</Text>
                </Pressable>
            </View>
        </View>
    );
});
