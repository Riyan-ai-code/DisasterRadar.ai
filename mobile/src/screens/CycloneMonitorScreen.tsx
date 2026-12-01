import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native';
import { colors } from '../constants/colors';
import {
  fetchActiveCyclones,
  fetchHistoricalCyclones,
  fetchCycloneCoastalExposure,
  evaluateCompoundCycloneFloodRisk
} from '../services/api';
import { useAppStore } from '../store/useAppStore';

export default function CycloneMonitorScreen() {
  const { params } = useAppStore();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeData, setActiveData] = useState<any>(null);
  const [historical, setHistorical] = useState<any[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exposure, setExposure] = useState<any>(null);
  const [compound, setCompound] = useState<any>(null);
  const [loadingCompound, setLoadingCompound] = useState(false);

  const loadBasin = async () => {
    setLoading(true);
    setError(null);
    try {
      const [act, hist] = await Promise.all([
        fetchActiveCyclones(false),
        fetchHistoricalCyclones()
      ]);
      setActiveData(act);
      setHistorical(hist);
      const defaultId = act?.activeCyclones?.[0]?.id || hist?.[0]?.id || null;
      if (defaultId) {
        setSelectedId(defaultId);
        await loadCycloneDetails(defaultId);
      }
    } catch (e: any) {
      setError(e?.message ?? 'Failed to load NIO cyclone telemetry.');
    } finally {
      setLoading(false);
    }
  };

  const loadCycloneDetails = async (cycloneId: string) => {
    setSelectedId(cycloneId);
    setLoadingCompound(true);
    try {
      const exp = await fetchCycloneCoastalExposure(cycloneId);
      setExposure(exp);
      const topDist = exp?.districts?.[0];
      const comp = await evaluateCompoundCycloneFloodRisk({
        cycloneId,
        districtId: topDist?.districtId,
        latitude: topDist?.latitude ?? params.latitude,
        longitude: topDist?.longitude ?? params.longitude,
        locationName: topDist ? `${topDist.districtName}, ${topDist.state}` : params.location,
        elevationM: topDist?.elevationM ?? params.elevation
      });
      setCompound(comp);
    } catch (e: any) {
      setError(e?.message ?? 'Unable to evaluate cyclone coastal exposure.');
    } finally {
      setLoadingCompound(false);
    }
  };

  useEffect(() => {
    loadBasin();
  }, []);

  const storms = [
    ...(activeData?.activeCyclones || []),
    ...historical.slice(0, 6)
  ];

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ padding: 14 }}>
      <View style={styles.headerCard}>
        <Text style={styles.eyebrow}>NORTH INDIAN OCEAN (IMD / GDACS)</Text>
        <Text style={styles.title}>Cyclone & Compound Coastal Risk</Text>
        <Text style={styles.subtitle}>
          {activeData?.basinStatusSummary || 'Monitoring Bay of Bengal & Arabian Sea tropical disturbances.'}
        </Text>
        <TouchableOpacity style={styles.refreshBtn} onPress={loadBasin}>
          <Text style={styles.refreshText}>↻ Refresh Basin Telemetry</Text>
        </TouchableOpacity>
      </View>

      {loading && <ActivityIndicator color={colors.accent} style={{ marginVertical: 20 }} />}
      {error && <Text style={styles.errorText}>{error}</Text>}

      {storms.length > 0 && (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>Select Active or Historical Cyclone</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {storms.map((s: any) => {
              const active = s.id === selectedId;
              return (
                <TouchableOpacity
                  key={s.id}
                  onPress={() => loadCycloneDetails(s.id)}
                  style={[styles.stormChip, active && styles.stormChipActive]}
                >
                  <Text style={[styles.stormName, active && { color: colors.accent }]}>🌀 {s.stormName}</Text>
                  <Text style={styles.stormMeta}>{s.imdCategory} • {s.maxSustainedWindKmh} km/h</Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        </View>
      )}

      {loadingCompound && <ActivityIndicator color={colors.accent} style={{ marginVertical: 14 }} />}

      {compound && (
        <View style={styles.card}>
          <Text style={styles.eyebrow}>COMPOUND CYCLONE-TO-FLOOD BRIDGE</Text>
          <Text style={styles.cardTitle}>{compound.targetLocation}</Text>
          <View style={styles.kpiRow}>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiLabel}>Compound Score</Text>
              <Text style={[styles.kpiValue, { color: '#ef4444' }]}>{compound.compoundRiskScore}%</Text>
              <Text style={styles.kpiSub}>{compound.compoundRiskLevel}</Text>
            </View>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiLabel}>Flood Ensemble</Text>
              <Text style={[styles.kpiValue, { color: '#38bdf8' }]}>{compound.floodModelProbability}%</Text>
              <Text style={styles.kpiSub}>{compound.floodModelRiskLevel}</Text>
            </View>
            <View style={styles.kpiBox}>
              <Text style={styles.kpiLabel}>Rainband (24h)</Text>
              <Text style={[styles.kpiValue, { color: '#34d399' }]}>{compound.cycloneInducedRainfall24hMm} mm</Text>
              <Text style={styles.kpiSub}>{compound.cycloneWindExposureKmh} km/h wind</Text>
            </View>
          </View>
          <Text style={styles.recText}>{compound.operationalRecommendation}</Text>
        </View>
      )}

      {exposure?.districts?.length > 0 && (
        <View style={styles.card}>
          <Text style={styles.eyebrow}>COASTAL DISTRICT EXPOSURE</Text>
          {exposure.districts.slice(0, 6).map((d: any) => (
            <TouchableOpacity
              key={d.districtId}
              style={styles.distRow}
              onPress={() =>
                evaluateCompoundCycloneFloodRisk({
                  cycloneId: selectedId,
                  districtId: d.districtId,
                  latitude: d.latitude,
                  longitude: d.longitude,
                  locationName: `${d.districtName}, ${d.state}`,
                  elevationM: d.elevationM
                }).then(setCompound).catch(() => {})
              }
            >
              <View style={{ flex: 1 }}>
                <Text style={styles.distName}>{d.districtName}, {d.state}</Text>
                <Text style={styles.distMeta}>
                  {d.distanceToTrackKm} km from track • {d.estimatedWindKmh} km/h • {d.estimatedRainfall24hMm}mm/24h
                </Text>
              </View>
              <Text style={styles.distScore}>{d.exposureScore}%</Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  headerCard: { backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.border, marginBottom: 12 },
  eyebrow: { fontSize: 10, fontWeight: '800', color: colors.accent, letterSpacing: 0.8, marginBottom: 4 },
  title: { fontSize: 18, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 12, color: colors.textMuted, marginTop: 4 },
  refreshBtn: { alignSelf: 'flex-start', marginTop: 10, backgroundColor: '#0f172a', borderWidth: 1, borderColor: colors.accent, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  refreshText: { fontSize: 12, fontWeight: '700', color: colors.accent },
  errorText: { color: '#f87171', fontSize: 12, marginBottom: 10 },
  section: { marginBottom: 12 },
  sectionTitle: { fontSize: 12, fontWeight: '700', color: colors.textMuted, marginBottom: 8 },
  stormChip: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10, minWidth: 140 },
  stormChipActive: { borderColor: colors.accent, backgroundColor: '#0f172a' },
  stormName: { fontSize: 13, fontWeight: '800', color: colors.text },
  stormMeta: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  card: { backgroundColor: colors.panel, borderRadius: 12, padding: 14, borderWidth: 1, borderColor: colors.border, marginBottom: 12 },
  cardTitle: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: 10 },
  kpiRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  kpiBox: { flex: 1, backgroundColor: '#0f172a', borderRadius: 8, padding: 10, borderWidth: 1, borderColor: colors.border },
  kpiLabel: { fontSize: 10, color: colors.textMuted, fontWeight: '600' },
  kpiValue: { fontSize: 16, fontWeight: '800', marginTop: 3 },
  kpiSub: { fontSize: 10, color: colors.textFaint, marginTop: 2 },
  recText: { fontSize: 12, color: colors.text, lineHeight: 18 },
  distRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.border },
  distName: { fontSize: 13, fontWeight: '700', color: colors.text },
  distMeta: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  distScore: { fontSize: 14, fontWeight: '800', color: '#f97316', marginLeft: 8 }
});
