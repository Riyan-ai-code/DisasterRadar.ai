import React, { useState } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { Zap, Globe2, ShieldCheck, Wind } from 'lucide-react-native';
import { colors } from '../constants/colors';
import { useAppStore } from '../store/useAppStore';
import { useDataStore } from '../store/useDataStore';
import type { StationData } from '../types/api';

import TopMetrics from '../components/dashboard/TopMetrics';
import StationMap from '../components/dashboard/StationMap';
import ModelPerformanceStrip from '../components/dashboard/ModelPerformanceStrip';
import RecentPredictionsTable from '../components/dashboard/RecentPredictionsTable';
import InfoBanner from '../components/shared/InfoBanner';

export default function DashboardScreen() {
  const navigation = useNavigation<any>();
  const { params, prediction, setParams } = useAppStore();
  const { stations, recentPredictions, isLoading, error, loadInitialData } = useDataStore();

  const handleSelectStation = (station: StationData) => {
    setParams({
      rainfall24h: station.r24,
      rainfall72h: station.r72,
      temperature: station.temp,
      humidity: station.hum,
      elevation: station.elev,
      latitude: station.lat,
      longitude: station.lng,
      location: station.name
    });
  };

  const soilVal = (params as any)?.soilMoisture ?? (prediction as any)?.soilMoisture;
  const riverVal = (params as any)?.riverDischarge ?? (prediction as any)?.riverDischarge;
  const rfProb = (prediction as any)?.rfProbability ?? (prediction as any)?.rf_probability;
  const xgbProb = (prediction as any)?.xgbProbability ?? (prediction as any)?.xgb_probability;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ padding: 14 }}>
      <View style={styles.hero}>
        <View style={styles.heroBadge}><Text style={styles.heroBadgeText}>SATELLITE METEOROLOGICAL INTELLIGENCE</Text></View>
        <Text style={styles.heroTitle}>Predict Flood Risk Before It Becomes a Disaster.</Text>
        <Text style={styles.heroSubtitle}>
          Real-time hydrological intelligence powered by a calibrated 25-feature RF + XGBoost ensemble, ingesting
          live Open-Meteo weather & soil moisture, GloFAS river discharge, and Copernicus DEM telemetry.
        </Text>
        <View style={styles.heroActions}>
          <TouchableOpacity style={[styles.heroBtn, styles.heroBtnPrimary]} onPress={() => navigation.navigate('PredictRisk')}>
            <Zap size={15} color="#fff" />
            <Text style={styles.heroBtnPrimaryText}>Predict Risk Studio</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.heroBtn} onPress={() => navigation.navigate('CycloneMonitor')}>
            <Wind size={15} color={colors.accent} />
            <Text style={styles.heroBtnText}>Cyclone & Coastal</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.heroBtn} onPress={() => navigation.navigate('GlobeGis')}>
            <Globe2 size={15} color={colors.accent} />
            <Text style={styles.heroBtnText}>World GIS Map</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.heroBtn} onPress={() => navigation.navigate('Evacuation')}>
            <ShieldCheck size={15} color={colors.accent} />
            <Text style={styles.heroBtnText}>Offline Evacuation</Text>
          </TouchableOpacity>
        </View>
      </View>

      {isLoading && (
        <View style={styles.loadingRow}>
          <ActivityIndicator color={colors.accent} />
          <Text style={styles.loadingText}>Loading live telemetry…</Text>
        </View>
      )}
      {error && !isLoading && (
        <TouchableOpacity style={styles.errorBanner} onPress={loadInitialData}>
          <Text style={styles.errorText}>{error} — tap to retry</Text>
        </TouchableOpacity>
      )}

      <TopMetrics
        probability={prediction?.probability ?? 0}
        riskLevel={prediction?.riskLevel ?? 'LOW'}
        location={prediction?.location ?? params.location ?? ''}
        latitude={prediction?.latitude ?? params.latitude}
        longitude={prediction?.longitude ?? params.longitude}
        recommendation={prediction?.recommendation ?? ''}
        onOpenExplainer={() => navigation.navigate('AiExplainer')}
      />

      {/* Executive Live Hydrological Briefing (matches Web Executive Dashboard) */}
      <View style={styles.briefingCard}>
        <View style={styles.briefingHeader}>
          <View>
            <Text style={styles.briefingEyebrow}>LIVE HYDROLOGICAL BRIEFING</Text>
            <Text style={styles.briefingLoc}>{params.location || 'Active Monitored Zone'}</Text>
          </View>
          <TouchableOpacity style={styles.refreshPill} onPress={loadInitialData}>
            <Text style={styles.refreshPillText}>↻ Refresh Live</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.kpiGrid}>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>RAINFALL (24H / 72H)</Text>
            <Text style={styles.kpiVal}>{Number(params.rainfall24h ?? 0).toFixed(1)} / {Number(params.rainfall72h ?? 0).toFixed(1)} mm</Text>
          </View>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>SOIL SATURATION</Text>
            <Text style={styles.kpiVal}>{soilVal != null ? `${Number(soilVal).toFixed(3)} m³/m³` : 'Synced (Live)'}</Text>
          </View>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>RIVER DISCHARGE</Text>
            <Text style={styles.kpiVal}>{riverVal != null ? `${Number(riverVal).toFixed(1)} m³/s` : 'Synced (Live)'}</Text>
          </View>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>ELEVATION & SLOPE</Text>
            <Text style={styles.kpiVal}>{Math.round(Number(params.elevation ?? 0))} m • {Number((params as any).slope ?? 0).toFixed(1)}°</Text>
          </View>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>ATMOSPHERE</Text>
            <Text style={styles.kpiVal}>{Number(params.temperature ?? 0).toFixed(1)}°C • {Math.round(Number(params.humidity ?? 0))}%</Text>
          </View>
          <View style={styles.kpiTile}>
            <Text style={styles.kpiLabel}>ENSEMBLE (RF / XGB)</Text>
            <Text style={styles.kpiVal}>
              {rfProb != null && xgbProb != null ? `${Math.round(rfProb)}% / ${Math.round(xgbProb)}%` : `${Math.round(prediction?.probability ?? 0)}%`}
            </Text>
          </View>
        </View>
      </View>

      <StationMap stations={stations} onSelectStation={handleSelectStation} />

      <ModelPerformanceStrip onOpenFullPerformance={() => navigation.navigate('ModelPerformance')} />

      <RecentPredictionsTable predictions={recentPredictions} />

      <InfoBanner />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  hero: { marginBottom: 16 },
  heroBadge: {
    alignSelf: 'flex-start', backgroundColor: 'rgba(16,185,129,0.12)', borderWidth: 1, borderColor: 'rgba(16,185,129,0.3)',
    borderRadius: 20, paddingHorizontal: 10, paddingVertical: 4, marginBottom: 10
  },
  heroBadgeText: { fontSize: 10, fontWeight: '800', color: colors.success, letterSpacing: 0.4 },
  heroTitle: { fontSize: 24, fontWeight: '800', color: colors.text, lineHeight: 30 },
  heroSubtitle: { fontSize: 13, color: colors.textMuted, marginTop: 10, lineHeight: 19 },
  heroActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14 },
  heroBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.panel,
    borderWidth: 1, borderColor: colors.borderAccent, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9
  },
  heroBtnPrimary: { backgroundColor: colors.accentDark, borderColor: colors.accent },
  heroBtnText: { color: colors.accent, fontSize: 12, fontWeight: '700' },
  heroBtnPrimaryText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  loadingText: { color: colors.textMuted, fontSize: 12 },
  errorBanner: { backgroundColor: 'rgba(239,68,68,0.1)', borderWidth: 1, borderColor: 'rgba(239,68,68,0.3)', borderRadius: 8, padding: 10, marginBottom: 12 },
  errorText: { color: '#f87171', fontSize: 12 },
  predictError: { color: '#f87171', fontSize: 11, marginTop: 8 },
  briefingCard: { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.borderAccent, borderRadius: 12, padding: 14, marginBottom: 14 },
  briefingHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  briefingEyebrow: { fontSize: 10, fontWeight: '800', color: colors.accent, letterSpacing: 0.7 },
  briefingLoc: { fontSize: 15, fontWeight: '700', color: colors.text, marginTop: 2 },
  refreshPill: { backgroundColor: '#0f172a', borderWidth: 1, borderColor: colors.accent, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  refreshPillText: { fontSize: 11, fontWeight: '700', color: colors.accent },
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  kpiTile: { flexBasis: '48%', backgroundColor: '#0f172a', borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10 },
  kpiLabel: { fontSize: 9, fontWeight: '700', color: colors.textMuted, letterSpacing: 0.4 },
  kpiVal: { fontSize: 13, fontWeight: '800', color: colors.text, marginTop: 4 }
});
