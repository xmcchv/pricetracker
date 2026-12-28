import React, { useEffect, useState } from 'react';
import { BackHandler, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { initApiConfig } from './src/api';
import { StoreProvider, TabKey, useStore } from './src/store';
import { theme } from './src/theme';
import HomeScreen from './src/screens/HomeScreen';
import DetailScreen from './src/screens/DetailScreen';
import ProductScreen from './src/screens/ProductScreen';
import CompareScreen from './src/screens/CompareScreen';
import AddItemScreen from './src/screens/AddItemScreen';

function BottomBar({ active }: { active: TabKey }) {
  const { setTab } = useStore();
  const items: { key: TabKey; label: string; icon: any; iconActive: any }[] = [
    { key: 'home', label: '商品', icon: 'home-outline', iconActive: 'home' },
    { key: 'compare', label: '对比', icon: 'analytics-outline', iconActive: 'analytics' },
    { key: 'add', label: '添加商品', icon: 'add-circle-outline', iconActive: 'add-circle' },
  ];
  return (
    <SafeAreaView edges={['bottom']} style={styles.bottomSafe}>
      <View style={styles.bottomBar}>
        {items.map((it) => {
          const on = active === it.key;
          return (
            <TouchableOpacity key={it.key} style={styles.tabItem} onPress={() => setTab(it.key)}>
              <Ionicons name={on ? it.iconActive : it.icon} size={23} color={on ? theme.primary : theme.muted} />
              <Text style={[styles.tabLabel, on && { color: theme.primary, fontWeight: '700' }]}>{it.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

function RouterView() {
  const { route, goBack } = useStore();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    initApiConfig().finally(() => setReady(true));
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (route.name !== 'tabs') {
        goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [route, goBack]);

  if (!ready) {
    return (
      <SafeAreaView style={styles.loadingWrap}>
        <Text style={{ color: theme.subtext }}>正在加载价格跟踪…</Text>
      </SafeAreaView>
    );
  }

  if (route.name === 'product') {
    return <ProductScreen key={`${route.id}-${route.role || 'default'}`} id={route.id} initialRole={route.role} />;
  }
  if (route.name === 'detail') {
    return <DetailScreen id={route.id} />;
  }
  if (route.name === 'addToProduct') {
    return <AddItemScreen addTo={{ productId: route.productId, kind: route.kind, role: route.role, productName: route.productName }} />;
  }
  if (route.name === 'edit') {
    return <AddItemScreen editId={route.id} />;
  }
  if (route.name === 'add') {
    return (
      <View style={{ flex: 1, backgroundColor: theme.bg }}>
        <View style={{ flex: 1 }}>
          <AddItemScreen />
        </View>
        <BottomBar active="add" />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.bg }}>
      <View style={{ flex: 1 }}>
        {route.tab === 'home' && <HomeScreen />}
        {route.tab === 'compare' && <CompareScreen />}
        {route.tab === 'add' && <AddItemScreen />}
      </View>
      <BottomBar active={route.tab} />
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <StoreProvider>
        <RouterView />
      </StoreProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  bottomSafe: { backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: theme.border },
  bottomBar: { flexDirection: 'row', height: 56, alignItems: 'center' },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  tabLabel: { fontSize: 11, color: theme.muted, fontWeight: '500' },
  loadingWrap: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.bg },
});
