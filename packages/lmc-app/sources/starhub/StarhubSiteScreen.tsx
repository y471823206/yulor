import * as React from 'react';
import { Linking, Platform, Pressable, Text, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useStarhubPortalConfig } from './portalConfig';

export const StarhubSiteScreen = React.memo(function StarhubSiteScreen() {
    const { theme } = useUnistyles();
    const { config } = useStarhubPortalConfig();
    const [reloadKey, setReloadKey] = React.useState(0);

    const resolvedUrl = React.useMemo(() => {
        if (Platform.OS !== 'web') return config.siteUrl;
        if (/^https?:\/\//i.test(config.siteUrl)) return config.siteUrl;
        return `${window.location.origin}${config.siteUrl.startsWith('/') ? '' : '/'}${config.siteUrl}`;
    }, [config.siteUrl]);

    const openExternal = React.useCallback(() => {
        if (Platform.OS === 'web') {
            window.open(resolvedUrl, '_blank', 'noopener,noreferrer');
        } else {
            void Linking.openURL(resolvedUrl);
        }
    }, [resolvedUrl]);

    if (Platform.OS !== 'web') {
        return (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: theme.colors.surface }}>
                <Text style={{ fontSize: 18, fontWeight: '600', color: theme.colors.text, marginBottom: 10 }}>
                    {config.siteLabel}
                </Text>
                <Text style={{ fontSize: 14, color: theme.colors.textSecondary, textAlign: 'center', marginBottom: 20 }}>
                    点击下方按钮在浏览器中打开个人网站。
                </Text>
                <Pressable
                    onPress={openExternal}
                    style={{ paddingHorizontal: 18, paddingVertical: 10, borderRadius: 10, backgroundColor: theme.colors.text }}
                >
                    <Text style={{ color: theme.colors.surface, fontWeight: '600', fontSize: 14 }}>打开官网</Text>
                </Pressable>
            </View>
        );
    }

    return (
        <View style={{ flex: 1, position: 'relative', backgroundColor: theme.colors.surface }}>
            <iframe
                key={`${resolvedUrl}#${reloadKey}`}
                src={resolvedUrl}
                title={config.siteLabel}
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
                    testID="starhub-site-refresh"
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
                    testID="starhub-site-open-external"
                    onPress={openExternal}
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
                    <Text style={{ fontSize: 12, fontWeight: '500', color: theme.colors.text }}>新窗口打开</Text>
                </Pressable>
            </View>
        </View>
    );
});
