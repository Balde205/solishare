import React, { useState, useEffect, useRef } from "react";
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  FlatList,
  Pressable,
  Alert,
  ActivityIndicator,
  ScrollView,
  Modal,
  Switch,
  KeyboardAvoidingView,
  Platform,
  Image
} from "react-native";
import * as SecureStore from "expo-secure-store";
import Constants from "expo-constants";
import * as Location from "expo-location";
import { CameraView, useCameraPermissions } from "expo-camera";
import QRCode from "react-native-qrcode-svg";
import api, { setOnUnauthorized } from "./src/services/api";
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import { FEATURES } from "./src/config/features";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

function getImpactBadge(points) {
  if (points >= 100) return { label: "Ambassadeur Campus", icon: "🏆" };
  if (points >= 50) return { label: "Gardien Anti-Gaspi", icon: "🌳" };
  if (points >= 20) return { label: "Acteur Engagé", icon: "🌿" };
  return { label: "Colibri Solidaire", icon: "🌱" };
}

function extractApiError(error, fallback) {
  if (!error?.response) {
    return "Serveur inaccessible. Vérifiez votre connexion internet.";
  }
  const data = error.response.data;
  if (Array.isArray(data?.issues) && data.issues[0]?.message) return data.issues[0].message;
  if (Array.isArray(data?.details) && data.details[0]?.message) return data.details[0].message;
  if (typeof data?.error === "string") return data.error;
  return fallback;
}

export default function App() {
  const [authMode, setAuthMode] = useState("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState("particulier");
  const [siret, setSiret] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");

  const [user, setUser] = useState(null);
  const [stats, setStats] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [tab, setTab] = useState("offers");
  const [offers, setOffers] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [myDonations, setMyDonations] = useState([]);

  const [gpsMode, setGpsMode] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState("all");

  const [notifPrefs, setNotifPrefs] = useState({
    notify_reservations: true,
    notify_reminders: true
  });
  const [savingPrefs, setSavingPrefs] = useState(false);

  const [donTitle, setDonTitle] = useState("");
  const [donDesc, setDonDesc] = useState("");
  const [donCategory, setDonCategory] = useState("alimentaire");
  const [offerType, setOfferType] = useState("don");
  const [priceEuros, setPriceEuros] = useState("");
  const [donDurationHours, setDonDurationHours] = useState(4);
  const [manualAddress, setManualAddress] = useState("");
  const [banSuggestions, setBanSuggestions] = useState([]);
  const [selectedBanLocation, setSelectedBanLocation] = useState(null);
  const [searchingBan, setSearchingBan] = useState(false);
  const [selectedPhoto, setSelectedPhoto] = useState(null);
  const [publishing, setPublishing] = useState(false);

  const [qrInput, setQrInput] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  const [chatModalOpen, setChatModalOpen] = useState(false);
  const [chatReservationId, setChatReservationId] = useState(null);
  const [chatTitle, setChatTitle] = useState("");
  const [chatMessages, setChatMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [loadingChat, setLoadingChat] = useState(false);
  const [sendingChat, setSendingChat] = useState(false);
  const chatListRef = useRef(null);

  async function refreshAllData() {
    await Promise.all([
      loadStats(),
      loadOffers(),
      loadReservations(),
      loadMyDonations(),
      loadNotificationPreferences()
    ]);
  }

  async function enregistrerAppareilPourNotifications() {
    if (!Device.isDevice) return;

    try {
      const { status: statutActuel } = await Notifications.getPermissionsAsync();
      let statutFinal = statutActuel;

      if (statutActuel !== "granted") {
        const { status } = await Notifications.requestPermissionsAsync();
        statutFinal = status;
      }

      if (statutFinal !== "granted") return;

      const projectId =
        Constants?.expoConfig?.extra?.eas?.projectId ?? Constants?.easConfig?.projectId;
      const donneesToken = await Notifications.getExpoPushTokenAsync(
        projectId ? { projectId } : undefined
      );
      const fcmToken = donneesToken.data;

      await api.post("/auth/fcm-token", { fcmToken });
    } catch (erreur) {
      console.log("Info push token :", erreur.message);
    }
  }

  useEffect(() => {
    setOnUnauthorized(() => {
      setUser(null);
      setStats(null);
      setOffers([]);
      setReservations([]);
      setMyDonations([]);
      setChatModalOpen(false);
    });

    async function restoreSession() {
      try {
        const token = await SecureStore.getItemAsync("solishare_token");
        if (!token) return;

        const { data } = await api.get("/auth/me");
        if (!FEATURES.ENABLE_PRO_MODULE && data.user?.role !== "particulier") {
          await SecureStore.deleteItemAsync("solishare_token");
          setUser(null);
          return;
        }
        setUser(data.user);
        await refreshAllData();
      } catch {
        await SecureStore.deleteItemAsync("solishare_token");
        setUser(null);
      } finally {
        setInitializing(false);
      }
    }

    restoreSession();
  }, []);

  useEffect(() => {
    if (user) {
      enregistrerAppareilPourNotifications();
    }
  }, [user]);

  useEffect(() => {
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response?.notification?.request?.content?.data;
      if (data?.type === "chat_message" && data?.reservationId && user) {
        openChat(data.reservationId, data.offerTitle || "Discussion retrait");
      }
    });
    return () => subscription.remove();
  }, [user]);

  useEffect(() => {
    if (!FEATURES.ENABLE_PRO_MODULE && user && user.role !== "particulier") {
      logout();
    }
  }, [user, tab]);

  useEffect(() => {
    if (!chatModalOpen || !chatReservationId) return;
    const interval = setInterval(() => {
      fetchChatMessages(chatReservationId, true);
    }, 4000);
    return () => clearInterval(interval);
  }, [chatModalOpen, chatReservationId]);

  async function fetchChatMessages(reservationId, silent = false) {
    if (!silent) setLoadingChat(true);
    try {
      const { data } = await api.get(`/messages/${reservationId}`);
      setChatMessages(data.messages || []);
    } catch (e) {
      if (!silent) {
        Alert.alert("Messagerie", extractApiError(e, "Impossible de charger les messages."));
      }
    } finally {
      if (!silent) setLoadingChat(false);
    }
  }

  function openChat(reservationId, title) {
    setChatReservationId(reservationId);
    setChatTitle(title || "Discussion retrait");
    setChatMessages([]);
    setChatInput("");
    setChatModalOpen(true);
    fetchChatMessages(reservationId, false);
  }

  async function sendChatMessage() {
    const trimmed = chatInput.trim();
    if (!trimmed || !chatReservationId || sendingChat) return;
    setSendingChat(true);
    try {
      await api.post(`/messages/${chatReservationId}`, { content: trimmed });
      setChatInput("");
      await fetchChatMessages(chatReservationId, true);
    } catch (e) {
      Alert.alert("Envoi impossible", extractApiError(e, "Impossible d'envoyer le message."));
    } finally {
      setSendingChat(false);
    }
  }

  async function loadStats() {
    try {
      const { data } = await api.get("/offers/stats/me");
      setStats(data);
    } catch {
      // Silencieux si indisponible
    }
  }

  async function loadNotificationPreferences() {
    try {
      const { data } = await api.get("/notifications/preferences");
      if (data?.preferences) {
        setNotifPrefs({
          notify_reservations: Boolean(data.preferences.notify_reservations),
          notify_reminders: Boolean(data.preferences.notify_reminders)
        });
      }
    } catch {
      // Silencieux si indisponible
    }
  }

  async function toggleNotificationPreference(key, value) {
    const previous = { ...notifPrefs };
    setNotifPrefs((prev) => ({ ...prev, [key]: value }));
    setSavingPrefs(true);
    try {
      const { data } = await api.patch("/notifications/preferences", { [key]: value });
      if (data?.preferences) {
        setNotifPrefs({
          notify_reservations: Boolean(data.preferences.notify_reservations),
          notify_reminders: Boolean(data.preferences.notify_reminders)
        });
      }
    } catch (e) {
      setNotifPrefs(previous);
      Alert.alert("Préférences", extractApiError(e, "Impossible d'enregistrer ce réglage."));
    } finally {
      setSavingPrefs(false);
    }
  }

  async function login() {
    if (!email.trim() || !password.trim()) {
      Alert.alert("Champs requis", "Veuillez renseigner votre email et votre mot de passe.");
      return;
    }
    setLoading(true);
    try {
      const { data } = await api.post("/auth/login", { email: email.trim(), password });

      if (!FEATURES.ENABLE_PRO_MODULE && data.user?.role !== "particulier") {
        Alert.alert(
          "Espace Pro bientôt disponible",
          "SoliShare est actuellement ouvert uniquement au partage entre étudiants. L'espace commerçants arrivera dans une prochaine mise à jour."
        );
        setLoading(false);
        return;
      }

      await SecureStore.setItemAsync("solishare_token", data.token);
      setUser(data.user);
      setOfferType("don");
      setPriceEuros("");
      await refreshAllData();
    } catch (e) {
      Alert.alert("Connexion impossible", extractApiError(e, "Vérifiez vos identifiants."));
    } finally {
      setLoading(false);
    }
  }

  async function register() {
    if (!fullName.trim() || !email.trim() || !password.trim()) {
      Alert.alert("Champs requis", "Veuillez remplir tous les champs du formulaire d'inscription.");
      return;
    }
    if (password.length < 8) {
      Alert.alert("Mot de passe trop court", "Le mot de passe doit contenir au moins 8 caractères.");
      return;
    }

    const effectiveRole = FEATURES.ENABLE_PRO_ROLES_SIGNUP ? role : "particulier";

    if (effectiveRole !== "particulier" && !/^\d{14}$/.test(siret.trim())) {
      Alert.alert("SIRET invalide", "Le numéro SIRET doit contenir exactement 14 chiffres.");
      return;
    }

    setLoading(true);
    try {
      const payload = {
        full_name: fullName.trim(),
        email: email.trim(),
        password,
        role: effectiveRole,
        ...(effectiveRole !== "particulier"
          ? {
              siret: siret.trim(),
              ...(businessAddress.trim().length >= 5 ? { business_address: businessAddress.trim() } : {})
            }
          : {})
      };

      const { data } = await api.post("/auth/register", payload);

      if (data.token) {
        await SecureStore.setItemAsync("solishare_token", data.token);
        setUser(data.user);
      } else {
        const loginRes = await api.post("/auth/login", { email: email.trim(), password });
        await SecureStore.setItemAsync("solishare_token", loginRes.data.token);
        setUser(loginRes.data.user);
      }

      setSiret("");
      setBusinessAddress("");
      await refreshAllData();
      Alert.alert("Compte créé", "Bienvenue sur SoliShare ! Votre compte est opérationnel.");
    } catch (e) {
      Alert.alert("Inscription impossible", extractApiError(e, "Vérifiez les informations saisies."));
    } finally {
      setLoading(false);
    }
  }

  async function logout() {
    try {
      await api.post("/auth/logout");
    } catch {
      // Purge locale systématique
    }
    await SecureStore.deleteItemAsync("solishare_token");
    setUser(null);
    setStats(null);
    setOffers([]);
    setReservations([]);
    setMyDonations([]);
    setChatModalOpen(false);
    setPassword("");
    setTab("offers");
  }

  async function tryGetCurrentCoords() {
    const permission = await Location.requestForegroundPermissionsAsync();
    if (permission.status !== "granted") {
      return null;
    }
    const loc = await Location.getCurrentPositionAsync({
      accuracy: Location.Accuracy.Balanced
    });
    return loc.coords;
  }

  function filterOffersForActivePhase(rawOffers) {
    if (FEATURES.ENABLE_PRO_MODULE) return rawOffers || [];
    return (rawOffers || []).filter(
      (item) => item.offer_type === "don" && Number(item.price_cents || 0) === 0
    );
  }

  async function loadOffers(overrideQuery = searchQuery, overrideCategory = filterCategory) {
    const categoryParam = overrideCategory !== "all" ? overrideCategory : undefined;
    const textParam = overrideQuery.trim() || undefined;

    try {
      if (textParam) {
        const { data } = await api.get("/offers", {
          params: { q: textParam, category: categoryParam }
        });
        setOffers(filterOffersForActivePhase(data.offers));
        return;
      }

      const coords = await tryGetCurrentCoords();
      if (coords) {
        setGpsMode(true);
        const { data } = await api.get("/offers/nearby", {
          params: {
            longitude: coords.longitude,
            latitude: coords.latitude,
            radius_m: 3000,
            category: categoryParam
          }
        });
        setOffers(filterOffersForActivePhase(data.offers));
      } else {
        setGpsMode(false);
        const { data } = await api.get("/offers", {
          params: { category: categoryParam }
        });
        setOffers(filterOffersForActivePhase(data.offers));
      }
    } catch {
      try {
        setGpsMode(false);
        const { data } = await api.get("/offers", {
          params: { q: textParam, category: categoryParam }
        });
        setOffers(filterOffersForActivePhase(data.offers));
      } catch (fallbackErr) {
        Alert.alert("Offres", extractApiError(fallbackErr, "Chargement impossible."));
      }
    }
  }

  async function loadReservations() {
    try {
      const { data } = await api.get("/reservations/my");
      setReservations(data.reservations || []);
    } catch {
      // Silencieux pour les comptes commerçants
    }
  }

  async function loadMyDonations() {
    try {
      const { data } = await api.get("/offers/mine");
      setMyDonations(data.offers || []);
    } catch {
      // Silencieux si non applicable
    }
  }

  async function handleRefresh() {
    setRefreshing(true);
    try {
      await loadStats();
      if (tab === "offers") await loadOffers();
      else if (tab === "reservations") await loadReservations();
      else if (tab === "give") await loadMyDonations();
      else if (tab === "settings") await loadNotificationPreferences();
    } finally {
      setRefreshing(false);
    }
  }

  async function reserve(offer) {
    try {
      await api.post("/reservations", { offer_id: offer.id });
      await refreshAllData();
      setTab("reservations");
    } catch (e) {
      Alert.alert("Réservation impossible", extractApiError(e, "Cette offre n'est plus disponible."));
    }
  }

  async function cancelReservation(reservationId) {
    try {
      await api.post(`/reservations/${reservationId}/cancel`);
      await refreshAllData();
    } catch (e) {
      Alert.alert("Annulation impossible", extractApiError(e, "Réessayez."));
    }
  }

  async function searchAddressBAN() {
    if (manualAddress.trim().length < 3) {
      Alert.alert("Adresse courte", "Saisissez au moins 3 caractères (ex. Campus Saint-Martin-d'Hères).");
      return;
    }
    setSearchingBan(true);
    try {
      const { data } = await api.get("/offers/geocode", { params: { q: manualAddress.trim() } });
      setBanSuggestions(data.results || []);
      if (!data.results?.length) {
        Alert.alert("Aucun résultat", "Aucune adresse trouvée dans la Base Adresse Nationale.");
      }
    } catch (e) {
      Alert.alert("Géocodage", extractApiError(e, "Service d'adresse indisponible."));
    } finally {
      setSearchingBan(false);
    }
  }

  async function loadImagePickerSafely() {
    try {
      return await import("expo-image-picker");
    } catch {
      Alert.alert(
        "Module photo indisponible",
        "La sélection de photo nécessite la mise à jour EAS ou l'APK complet (non supportée dans cette version d'Expo Go)."
      );
      return null;
    }
  }

  async function pickPhotoFromLibrary() {
    const ImagePicker = await loadImagePickerSafely();
    if (!ImagePicker) return;
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Autorisation requise", "Autorisez l'accès à vos photos pour illustrer votre annonce.");
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.7
    });
    if (!result.canceled && result.assets?.[0]) {
      const asset = result.assets[0];
      const mime = ["image/jpeg", "image/png", "image/webp"].includes(asset.mimeType)
        ? asset.mimeType
        : "image/jpeg";
      setSelectedPhoto({ uri: asset.uri, mimeType: mime });
    }
  }

  async function takePhotoWithCamera() {
    const ImagePicker = await loadImagePickerSafely();
    if (!ImagePicker) return;
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) {
      Alert.alert("Caméra refusée", "Autorisez l'accès à la caméra pour prendre une photo.");
      return;
    }
    const result = await ImagePicker.launchCameraAsync({
      allowsEditing: true,
      aspect: [4, 3],
      quality: 0.7
    });
    if (!result.canceled && result.assets?.[0]) {
      const asset = result.assets[0];
      const mime = ["image/jpeg", "image/png", "image/webp"].includes(asset.mimeType)
        ? asset.mimeType
        : "image/jpeg";
      setSelectedPhoto({ uri: asset.uri, mimeType: mime });
    }
  }

  function promptPhotoSource() {
    Alert.alert("Ajouter une photo", "Choisissez la source de l'image", [
      { text: "Prendre une photo", onPress: takePhotoWithCamera },
      { text: "Choisir dans la galerie", onPress: pickPhotoFromLibrary },
      { text: "Annuler", style: "cancel" }
    ]);
  }

  async function uploadSelectedPhoto(photo) {
    const fileResponse = await fetch(photo.uri);
    const arrayBuffer = await fileResponse.arrayBuffer();
    if (arrayBuffer.byteLength > 2 * 1024 * 1024) {
      throw new Error("L'image dépasse 2 Mo. Choisissez une photo plus légère.");
    }
    const { data } = await api.post("/offers/upload-photo", arrayBuffer, {
      headers: { "Content-Type": photo.mimeType }
    });
    return data.photo_url;
  }

  async function publishOffer() {
    if (donTitle.trim().length < 3) {
      Alert.alert("Titre requis", "Indiquez un titre d'au moins 3 caractères.");
      return;
    }

    const isPro = FEATURES.ENABLE_PRO_MODULE && user && user.role !== "particulier";
    const finalType = isPro && FEATURES.ENABLE_FLASH_SALES ? offerType : "don";
    let priceCents = 0;

    if (finalType === "vente_flash") {
      const parsed = Number(priceEuros.replace(",", "."));
      if (Number.isNaN(parsed) || parsed <= 0) {
        Alert.alert("Prix invalide", "Indiquez un prix valide en euros (ex. 2.50).");
        return;
      }
      priceCents = Math.round(parsed * 100);
    }

    setPublishing(true);
    try {
      let longitude;
      let latitude;
      let addressLabel = "Position actuelle";

      if (selectedBanLocation) {
        longitude = selectedBanLocation.longitude;
        latitude = selectedBanLocation.latitude;
        addressLabel = selectedBanLocation.label;
      } else {
        const coords = await tryGetCurrentCoords();
        if (!coords) {
          Alert.alert(
            "Localisation requise",
            "Le GPS est désactivé. Recherchez et sélectionnez une adresse de retrait ci-dessous."
          );
          setPublishing(false);
          return;
        }
        longitude = coords.longitude;
        latitude = coords.latitude;
        try {
          const places = await Location.reverseGeocodeAsync({ latitude, longitude });
          if (places[0]) {
            const p = places[0];
            addressLabel = [p.name || p.street, p.postalCode, p.city].filter(Boolean).join(", ") || addressLabel;
          }
        } catch {
          // Garde le libellé par défaut
        }
      }

      let uploadedPhotoUrl = null;
      if (selectedPhoto) {
        uploadedPhotoUrl = await uploadSelectedPhoto(selectedPhoto);
      }

      const expiresAt = new Date(Date.now() + donDurationHours * 3600 * 1000).toISOString();

      await api.post("/offers", {
        title: donTitle.trim(),
        description: donDesc.trim(),
        category: donCategory,
        offer_type: finalType,
        price_cents: priceCents,
        photo_url: uploadedPhotoUrl,
        longitude,
        latitude,
        address_label: addressLabel,
        expires_at: expiresAt
      });

      setDonTitle("");
      setDonDesc("");
      setPriceEuros("");
      setManualAddress("");
      setBanSuggestions([]);
      setSelectedBanLocation(null);
      setSelectedPhoto(null);
      await refreshAllData();
      Alert.alert("Offre publiée", "Votre annonce est désormais visible !");
    } catch (e) {
      Alert.alert(
        "Publication impossible",
        e?.response ? extractApiError(e, "Réessayez.") : e?.message || "Réessayez."
      );
    } finally {
      setPublishing(false);
    }
  }

  async function cancelDonation(offerId) {
    try {
      await api.patch(`/offers/${offerId}/cancel`);
      await refreshAllData();
    } catch (e) {
      Alert.alert("Erreur", extractApiError(e, "Impossible d'annuler cette offre."));
    }
  }

  async function submitQrToken(rawToken) {
    const cleanToken = (rawToken || "").trim();
    if (!cleanToken) return;
    try {
      const { data } = await api.post("/reservations/validate-qr", { qr_token: cleanToken });
      setQrInput("");
      await refreshAllData();
      Alert.alert("Remise confirmée", `${data.offer_title} a bien été remis (+10 pts d'impact).`);
    } catch (e) {
      Alert.alert("QR invalide", extractApiError(e, "Ce pass est invalide ou déjà utilisé."));
    }
  }

  async function openQrScanner() {
    if (!cameraPermission?.granted) {
      const res = await requestCameraPermission();
      if (!res.granted) {
        Alert.alert(
          "Caméra refusée",
          "Autorisez l'accès à la caméra dans Réglages > Expo Go / SoliShare, ou saisissez le code manuellement."
        );
        return;
      }
    }
    setScanLocked(false);
    setScannerOpen(true);
  }

  function handleBarcodeScanned({ data }) {
    if (scanLocked) return;
    setScanLocked(true);
    setScannerOpen(false);
    submitQrToken(data);
  }

  if (initializing) {
    return (
      <SafeAreaView style={centerScreen}>
        <Text style={logoText}>SoliShare</Text>
        <ActivityIndicator size="large" color="#167A55" />
        <Text style={{ marginTop: 12, color: "#4B5563" }}>Vérification de la session...</Text>
      </SafeAreaView>
    );
  }

  const isPro = FEATURES.ENABLE_PRO_MODULE && user && user.role !== "particulier";
  const activeReservationsCount = reservations.filter((r) => r.status === "active").length;
  const totalPoints = stats?.impact?.total_points ?? 0;
  const savedCount = (stats?.offers?.redeemed_offers ?? 0) + (stats?.pickups?.redeemed_pickups ?? 0);
  const rank = getImpactBadge(totalPoints);

  return (
    <SafeAreaView style={{ flex: 1, padding: 18, backgroundColor: "#F5F8F6" }}>
      <Modal visible={scannerOpen} animationType="slide" onRequestClose={() => setScannerOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: "#000" }}>
          <View style={{ flex: 1 }}>
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={scanLocked ? undefined : handleBarcodeScanned}
            />
            <View style={scannerOverlay}>
              <Text style={{ color: "white", fontWeight: "700", fontSize: 16, textAlign: "center" }}>
                Placez le QR Code du pass dans le cadre
              </Text>
              <Pressable
                onPress={() => setScannerOpen(false)}
                style={[primaryBtn, { backgroundColor: "#374151", width: "100%", marginTop: 12 }]}
              >
                <Text style={{ color: "white", fontWeight: "700" }}>Fermer la caméra</Text>
              </Pressable>
            </View>
          </View>
        </SafeAreaView>
      </Modal>

      <Modal visible={chatModalOpen} animationType="slide" onRequestClose={() => setChatModalOpen(false)}>
        <SafeAreaView style={{ flex: 1, backgroundColor: "#F5F8F6" }}>
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" ? "padding" : "height"}
          >
            <View style={chatHeader}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: "800", color: "#111827" }} numberOfLines={1}>
                  💬 {chatTitle}
                </Text>
                <Text style={{ fontSize: 11, color: "#6B7280" }}>
                  Coordonnez le lieu et l'heure du retrait
                </Text>
              </View>
              <Pressable onPress={() => setChatModalOpen(false)} style={logoutBtn}>
                <Text style={{ fontWeight: "700", color: "#374151", fontSize: 12 }}>Fermer</Text>
              </Pressable>
            </View>

            {loadingChat ? (
              <View style={{ flex: 1, justifyContent: "center", alignItems: "center" }}>
                <ActivityIndicator size="large" color="#167A55" />
              </View>
            ) : (
              <FlatList
                ref={chatListRef}
                data={chatMessages}
                keyExtractor={(item) => String(item.id)}
                contentContainerStyle={{ padding: 14, gap: 8, flexGrow: 1 }}
                onContentSizeChange={() => chatListRef.current?.scrollToEnd({ animated: true })}
                ListEmptyComponent={
                  <Text style={emptyText}>
                    Aucun message pour le moment. Envoyez un message pour convenir du rendez-vous.
                  </Text>
                }
                renderItem={({ item }) => {
                  const isMe = item.sender_id === user?.id;
                  return (
                    <View style={[chatBubble, isMe ? chatBubbleMe : chatBubbleOther]}>
                      {!isMe && (
                        <Text style={{ fontSize: 11, fontWeight: "700", color: "#166534", marginBottom: 2 }}>
                          {item.sender_name}
                        </Text>
                      )}
                      <Text style={{ color: isMe ? "white" : "#111827", fontSize: 14 }}>
                        {item.content}
                      </Text>
                    </View>
                  );
                }}
              />
            )}

            <View style={chatInputRow}>
              <TextInput
                placeholder="Écrire un message..."
                value={chatInput}
                onChangeText={setChatInput}
                maxLength={500}
                style={[inputBordered, { flex: 1, backgroundColor: "white" }]}
              />
              <Pressable
                onPress={sendChatMessage}
                disabled={sendingChat || !chatInput.trim()}
                style={[primaryBtn, { marginTop: 0, paddingHorizontal: 16, justifyContent: "center", opacity: !chatInput.trim() ? 0.5 : 1 }]}
              >
                <Text style={{ color: "white", fontWeight: "700" }}>
                  {sendingChat ? "..." : "Envoyer"}
                </Text>
              </Pressable>
            </View>
          </KeyboardAvoidingView>
        </SafeAreaView>
      </Modal>

      <View style={headerRow}>
        <View>
          <Text style={logoText}>SoliShare</Text>
          {user && (
            <Text style={{ fontSize: 12, color: "#4B5563" }}>
              {user.full_name} · {FEATURES.ENABLE_PRO_MODULE ? user.role : "Étudiant"}
            </Text>
          )}
        </View>
        {user && (
          <Pressable onPress={logout} style={logoutBtn}>
            <Text style={{ fontWeight: "700", color: "#374151", fontSize: 12 }}>Déconnexion</Text>
          </Pressable>
        )}
      </View>

      {user && (
        <View style={impactBar}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text style={{ fontSize: 16 }}>{rank.icon}</Text>
            <Text style={{ fontWeight: "800", color: "#14532D", fontSize: 13 }}>{rank.label}</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
            <Text style={{ fontSize: 12, fontWeight: "700", color: "#166534" }}>
              {savedCount} {savedCount > 1 ? "paniers sauvés" : "panier sauvé"}
            </Text>
            <View style={pointsPill}>
              <Text style={{ color: "white", fontWeight: "800", fontSize: 12 }}>{totalPoints} pts</Text>
            </View>
          </View>
        </View>
      )}

      {!user ? (
        <ScrollView contentContainerStyle={{ paddingVertical: 20, gap: 12 }}>
          <View style={{ flexDirection: "row", backgroundColor: "#E5E7EB", borderRadius: 8, padding: 4, marginBottom: 8 }}>
            <Pressable
              onPress={() => setAuthMode("login")}
              style={{ flex: 1, paddingVertical: 10, alignItems: "center", backgroundColor: authMode === "login" ? "#167A55" : "transparent", borderRadius: 6 }}
            >
              <Text style={{ fontWeight: "700", color: authMode === "login" ? "white" : "#374151" }}>Connexion</Text>
            </Pressable>
            <Pressable
              onPress={() => setAuthMode("register")}
              style={{ flex: 1, paddingVertical: 10, alignItems: "center", backgroundColor: authMode === "register" ? "#167A55" : "transparent", borderRadius: 6 }}
            >
              <Text style={{ fontWeight: "700", color: authMode === "register" ? "white" : "#374151" }}>Créer un compte</Text>
            </Pressable>
          </View>

          {authMode === "register" && (
            <>
              <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151" }}>
                {FEATURES.ENABLE_PRO_ROLES_SIGNUP ? "Nom complet ou Nom de l'établissement" : "Nom complet"}
              </Text>
              <TextInput
                placeholder={FEATURES.ENABLE_PRO_ROLES_SIGNUP ? "Ex. Alhassane Baldé / Boulangerie Campus" : "Ex. Alhassane Baldé"}
                value={fullName}
                onChangeText={setFullName}
                style={field}
              />

              {FEATURES.ENABLE_PRO_ROLES_SIGNUP && (
                <>
                  <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>Type de compte</Text>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    {[
                      { key: "particulier", label: "Étudiant / Particulier" },
                      { key: "commercant", label: "Commerçant" },
                      { key: "association", label: "Association" }
                    ].map((r) => (
                      <Pressable
                        key={r.key}
                        onPress={() => setRole(r.key)}
                        style={[chip, role === r.key && chipActive]}
                      >
                        <Text style={{ fontSize: 11, fontWeight: "700", color: role === r.key ? "white" : "#374151", textAlign: "center" }}>
                          {r.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>

                  {role !== "particulier" && (
                    <>
                      <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>
                        Numéro SIRET (14 chiffres) *
                      </Text>
                      <TextInput
                        placeholder="Ex. 12345678901234"
                        keyboardType="numeric"
                        maxLength={14}
                        value={siret}
                        onChangeText={setSiret}
                        style={field}
                      />

                      <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>
                        Adresse de l'établissement (optionnel)
                      </Text>
                      <TextInput
                        placeholder="Ex. 12 Rue de la République, Grenoble"
                        value={businessAddress}
                        onChangeText={setBusinessAddress}
                        style={field}
                      />
                    </>
                  )}
                </>
              )}
            </>
          )}

          <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>Adresse email</Text>
          <TextInput
            placeholder="votre.email@univ-grenoble-alpes.fr"
            autoCapitalize="none"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
            style={field}
          />

          <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>Mot de passe</Text>
          <TextInput
            placeholder="8 caractères minimum"
            secureTextEntry
            value={password}
            onChangeText={setPassword}
            style={field}
          />

          {authMode === "login" ? (
            <Pressable onPress={login} disabled={loading} style={[primaryBtn, { marginTop: 12 }]}>
              <Text style={{ color: "white", fontWeight: "700", fontSize: 16 }}>
                {loading ? "Connexion..." : "Se connecter"}
              </Text>
            </Pressable>
          ) : (
            <Pressable onPress={register} disabled={loading} style={[primaryBtn, { marginTop: 12 }]}>
              <Text style={{ color: "white", fontWeight: "700", fontSize: 16 }}>
                {loading ? "Création..." : "S'inscrire sur SoliShare"}
              </Text>
            </Pressable>
          )}
        </ScrollView>
      ) : (
        <>
          <View style={{ flexDirection: "row", gap: 6, marginBottom: 12 }}>
            <Pressable
              onPress={() => { setTab("offers"); loadOffers(); }}
              style={[tabBtn, tab === "offers" && tabBtnActive]}
            >
              <Text style={[tabText, tab === "offers" && tabTextActive]}>Explorer</Text>
            </Pressable>

            {!isPro && (
              <Pressable
                onPress={() => { setTab("reservations"); loadReservations(); }}
                style={[tabBtn, tab === "reservations" && tabBtnActive]}
              >
                <Text style={[tabText, tab === "reservations" && tabTextActive]}>
                  Retraits ({activeReservationsCount})
                </Text>
              </Pressable>
            )}

            <Pressable
              onPress={() => { setTab("give"); loadMyDonations(); }}
              style={[tabBtn, tab === "give" && tabBtnActive]}
            >
              <Text style={[tabText, tab === "give" && tabTextActive]}>
                {isPro ? "+ Publier" : "+ Donner"}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => { setTab("settings"); loadNotificationPreferences(); }}
              style={[tabBtn, { flex: 0.7 }, tab === "settings" && tabBtnActive]}
            >
              <Text style={[tabText, tab === "settings" && tabTextActive]}>Réglages</Text>
            </Pressable>
          </View>

          {tab === "offers" && (
            <View style={{ flex: 1 }}>
              {!gpsMode && (
                <View style={warningBanner}>
                  <Text style={{ fontSize: 12, color: "#92400E", fontWeight: "600" }}>
                    Mode sans GPS actif : affichage des offres disponibles par ordre d'expiration.
                  </Text>
                </View>
              )}

              <View style={{ flexDirection: "row", gap: 8, marginBottom: 8 }}>
                <TextInput
                  placeholder="Rechercher une ville, campus, panier..."
                  value={searchQuery}
                  onChangeText={setSearchQuery}
                  onSubmitEditing={() => loadOffers(searchQuery, filterCategory)}
                  returnKeyType="search"
                  style={[field, { flex: 1, paddingVertical: 10 }]}
                />
                <Pressable
                  onPress={() => loadOffers(searchQuery, filterCategory)}
                  style={[primaryBtn, { marginTop: 0, paddingHorizontal: 14, justifyContent: "center" }]}
                >
                  <Text style={{ color: "white", fontWeight: "700" }}>OK</Text>
                </Pressable>
              </View>

              <View style={{ flexDirection: "row", gap: 6, marginBottom: 8 }}>
                {[
                  { key: "all", label: "Tout" },
                  { key: "alimentaire", label: "Alimentaire" },
                  { key: "materiel", label: "Matériel" }
                ].map((c) => (
                  <Pressable
                    key={c.key}
                    onPress={() => {
                      setFilterCategory(c.key);
                      loadOffers(searchQuery, c.key);
                    }}
                    style={[chip, filterCategory === c.key && chipActive]}
                  >
                    <Text style={{ fontSize: 12, fontWeight: "700", color: filterCategory === c.key ? "white" : "#374151" }}>
                      {c.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <FlatList
                data={offers}
                keyExtractor={(item) => item.id}
                refreshing={refreshing}
                onRefresh={handleRefresh}
                ListEmptyComponent={
                  <Text style={emptyText}>Aucune offre disponible. Tirez vers le bas pour actualiser.</Text>
                }
                renderItem={({ item }) => {
                  const isMine = item.owner_id === user.id;
                  return (
                    <View style={card}>
                      {!!item.photo_url && (
                        <Image
                          source={{ uri: item.photo_url }}
                          style={{ width: "100%", height: 165, borderRadius: 8, backgroundColor: "#E5E7EB" }}
                          resizeMode="cover"
                        />
                      )}
                      <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                        <Text style={{ fontWeight: "700", fontSize: 17, flex: 1 }}>{item.title}</Text>
                        <View style={badge(item.offer_type === "don" ? "#DCFCE7" : "#FEF3C7")}>
                          <Text style={{ fontSize: 12, fontWeight: "700", color: item.offer_type === "don" ? "#166534" : "#92400E" }}>
                            {item.offer_type === "don" ? "Gratuit" : `${(item.price_cents / 100).toFixed(2)} €`}
                          </Text>
                        </View>
                      </View>
                      {!!item.description && <Text style={{ color: "#374151" }}>{item.description}</Text>}
                      <Text style={{ fontSize: 12, color: "#6B7280" }}>
                        📍 {typeof item.distance_m === "number" ? `${item.distance_m} m · ` : ""}
                        {item.address_label}
                      </Text>
                      {isMine ? (
                        <View style={ownOfferTag}>
                          <Text style={{ color: "#166534", fontWeight: "700", fontSize: 13 }}>Votre annonce en ligne</Text>
                        </View>
                      ) : !isPro ? (
                        <Pressable onPress={() => reserve(item)} style={primaryBtn}>
                          <Text style={{ color: "white", fontWeight: "700" }}>Réserver</Text>
                        </Pressable>
                      ) : null}
                    </View>
                  );
                }}
              />
            </View>
          )}

          {tab === "reservations" && !isPro && (
            <FlatList
              data={reservations}
              keyExtractor={(item) => item.id}
              refreshing={refreshing}
              onRefresh={handleRefresh}
              ListEmptyComponent={<Text style={emptyText}>Aucune réservation enregistrée.</Text>}
              renderItem={({ item }) => (
                <View style={card}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                    <Text style={{ fontWeight: "700", fontSize: 17, flex: 1 }}>{item.offer_title}</Text>
                    <Text style={{ fontWeight: "700", fontSize: 12, color: item.status === "active" ? "#167A55" : "#6B7280" }}>
                      {item.status.toUpperCase()}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 13, color: "#4B5563" }}>{item.address_label}</Text>

                  {item.status === "active" && (
                    <>
                      <View style={qrBox}>
                        <Text style={{ fontSize: 11, fontWeight: "700", color: "#167A55" }}>
                          PASS DE RETRAIT (À PRÉSENTER)
                        </Text>
                        <View style={{ backgroundColor: "white", padding: 12, borderRadius: 8 }}>
                          <QRCode value={item.qr_token} size={160} />
                        </View>
                        <Text selectable style={{ fontSize: 10, color: "#555", textAlign: "center" }}>
                          {item.qr_token}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => openChat(item.id, item.offer_title)}
                        style={[primaryBtn, { backgroundColor: "#0F5132" }]}
                      >
                        <Text style={{ color: "white", fontWeight: "700" }}>💬 Discuter avec le donateur</Text>
                      </Pressable>
                      <Pressable onPress={() => cancelReservation(item.id)} style={[primaryBtn, { backgroundColor: "#B91C1C" }]}>
                        <Text style={{ color: "white", fontWeight: "700" }}>Annuler la réservation</Text>
                      </Pressable>
                    </>
                  )}
                </View>
              )}
            />
          )}

          {tab === "give" && (
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 30 }}>
              {(isPro || myDonations.some((d) => d.status === "reserve")) && (
                <View style={card}>
                  <Text style={{ fontSize: 16, fontWeight: "800", color: "#167A55" }}>
                    {isPro ? "Valider un retrait client" : "Valider la remise d'un don"}
                  </Text>
                  <Pressable onPress={openQrScanner} style={primaryBtn}>
                    <Text style={{ color: "white", fontWeight: "700", fontSize: 15 }}>📷 Scanner le QR Code</Text>
                  </Pressable>
                  <TextInput
                    placeholder="Ou coller le code du pass manuellement"
                    value={qrInput}
                    onChangeText={setQrInput}
                    autoCapitalize="none"
                    style={inputBordered}
                  />
                  {qrInput.trim().length > 0 && (
                    <Pressable onPress={() => submitQrToken(qrInput)} style={[primaryBtn, { backgroundColor: "#0F5132" }]}>
                      <Text style={{ color: "white", fontWeight: "700" }}>Valider le code saisi</Text>
                    </Pressable>
                  )}
                </View>
              )}

              <View style={card}>
                <Text style={{ fontSize: 17, fontWeight: "800", color: "#111827" }}>
                  {isPro ? "Publier une offre" : "Publier un don gratuit"}
                </Text>

                {isPro && FEATURES.ENABLE_FLASH_SALES && (
                  <View style={{ flexDirection: "row", gap: 8 }}>
                    {[
                      { key: "don", label: "Don gratuit" },
                      { key: "vente_flash", label: "Vente flash (€)" }
                    ].map((opt) => (
                      <Pressable
                        key={opt.key}
                        onPress={() => setOfferType(opt.key)}
                        style={[chip, offerType === opt.key && chipActive]}
                      >
                        <Text style={{ fontWeight: "700", color: offerType === opt.key ? "white" : "#374151" }}>
                          {opt.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}

                {isPro && FEATURES.ENABLE_FLASH_SALES && offerType === "vente_flash" && (
                  <TextInput
                    placeholder="Prix en euros (ex. 2.50)"
                    keyboardType="decimal-pad"
                    value={priceEuros}
                    onChangeText={setPriceEuros}
                    style={inputBordered}
                  />
                )}

                <TextInput
                  placeholder="Titre (ex. Panier boulangerie, 1 kg de pâtes...)"
                  value={donTitle}
                  onChangeText={setDonTitle}
                  style={inputBordered}
                />

                <TextInput
                  placeholder="Précisions (facultatif)"
                  value={donDesc}
                  onChangeText={setDonDesc}
                  style={inputBordered}
                />

                {selectedPhoto ? (
                  <View style={{ gap: 8 }}>
                    <Image
                      source={{ uri: selectedPhoto.uri }}
                      style={{ width: "100%", height: 165, borderRadius: 8, backgroundColor: "#E5E7EB" }}
                      resizeMode="cover"
                    />
                    <View style={{ flexDirection: "row", gap: 8 }}>
                      <Pressable
                        onPress={promptPhotoSource}
                        style={[chip, { backgroundColor: "#EBF5F0", paddingVertical: 10 }]}
                      >
                        <Text style={{ fontWeight: "700", color: "#166534", fontSize: 12 }}>Changer la photo</Text>
                      </Pressable>
                      <Pressable
                        onPress={() => setSelectedPhoto(null)}
                        style={[chip, { backgroundColor: "#FEE2E2", paddingVertical: 10 }]}
                      >
                        <Text style={{ fontWeight: "700", color: "#B91C1C", fontSize: 12 }}>Retirer</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <Pressable onPress={promptPhotoSource} style={photoPickerBtn}>
                    <Text style={{ fontWeight: "700", color: "#166534", fontSize: 13 }}>
                      📷 Ajouter une photo (facultatif)
                    </Text>
                  </Pressable>
                )}

                <Text style={{ fontSize: 12, fontWeight: "700", color: "#374151", marginTop: 4 }}>
                  Adresse de retrait (laisser vide pour utiliser le GPS)
                </Text>
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <TextInput
                    placeholder="Ex. 120 Rue de la Piscine, Saint-Martin-d'Hères"
                    value={manualAddress}
                    onChangeText={(txt) => {
                      setManualAddress(txt);
                      setSelectedBanLocation(null);
                    }}
                    style={[inputBordered, { flex: 1 }]}
                  />
                  <Pressable
                    onPress={searchAddressBAN}
                    disabled={searchingBan}
                    style={[primaryBtn, { marginTop: 0, paddingHorizontal: 12, justifyContent: "center" }]}
                  >
                    <Text style={{ color: "white", fontWeight: "700", fontSize: 12 }}>
                      {searchingBan ? "..." : "Chercher"}
                    </Text>
                  </Pressable>
                </View>

                {selectedBanLocation && (
                  <Text style={{ fontSize: 12, color: "#166534", fontWeight: "700" }}>
                    ✓ Adresse validée : {selectedBanLocation.label}
                  </Text>
                )}

                {banSuggestions.map((item, idx) => (
                  <Pressable
                    key={`${item.label}-${idx}`}
                    onPress={() => {
                      setSelectedBanLocation(item);
                      setManualAddress(item.label);
                      setBanSuggestions([]);
                    }}
                    style={{ padding: 10, backgroundColor: "#EBF5F0", borderRadius: 8 }}
                  >
                    <Text style={{ fontSize: 12, color: "#14532D", fontWeight: "600" }}>{item.label}</Text>
                  </Pressable>
                ))}

                <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
                  {["alimentaire", "materiel"].map((cat) => (
                    <Pressable
                      key={cat}
                      onPress={() => setDonCategory(cat)}
                      style={[chip, donCategory === cat && chipActive]}
                    >
                      <Text style={{ fontWeight: "700", color: donCategory === cat ? "white" : "#374151", textTransform: "capitalize" }}>
                        {cat}
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <View style={{ flexDirection: "row", gap: 8, marginTop: 4 }}>
                  {[2, 4, 24].map((h) => (
                    <Pressable
                      key={h}
                      onPress={() => setDonDurationHours(h)}
                      style={[chip, donDurationHours === h && chipActive]}
                    >
                      <Text style={{ fontWeight: "700", color: donDurationHours === h ? "white" : "#374151" }}>
                        Dispo {h}h
                      </Text>
                    </Pressable>
                  ))}
                </View>

                <Pressable onPress={publishOffer} disabled={publishing} style={primaryBtn}>
                  <Text style={{ color: "white", fontWeight: "700" }}>
                    {publishing ? "Publication..." : isPro ? "Publier l'offre" : "Publier mon don"}
                  </Text>
                </Pressable>
              </View>

              <Text style={{ fontWeight: "800", fontSize: 15, marginTop: 18, color: "#374151" }}>
                {isPro ? `Mes offres publiées (${myDonations.length})` : `Mes dons publiés (${myDonations.length})`}
              </Text>
              {myDonations.map((don) => (
                <View key={don.id} style={card}>
                  <View style={{ flexDirection: "row", justifyContent: "space-between" }}>
                    <Text style={{ fontWeight: "700", fontSize: 16 }}>{don.title}</Text>
                    <Text style={{ fontSize: 12, fontWeight: "700", color: don.status === "disponible" ? "#167A55" : "#6B7280" }}>
                      {don.status.toUpperCase()}
                    </Text>
                  </View>
                  {don.receiver_name && (
                    <Text style={{ fontSize: 12, color: "#167A55" }}>Réservé par : {don.receiver_name}</Text>
                  )}
                  {don.status === "reserve" && don.reservation_id && (
                    <Pressable
                      onPress={() => openChat(don.reservation_id, `${don.title} (${don.receiver_name || "Bénéficiaire"})`)}
                      style={[primaryBtn, { backgroundColor: "#0F5132" }]}
                    >
                      <Text style={{ color: "white", fontWeight: "700" }}>💬 Discuter avec le bénéficiaire</Text>
                    </Pressable>
                  )}
                  {don.status === "disponible" && (
                    <Pressable onPress={() => cancelDonation(don.id)} style={[primaryBtn, { backgroundColor: "#B91C1C" }]}>
                      <Text style={{ color: "white", fontWeight: "700" }}>Retirer cette annonce</Text>
                    </Pressable>
                  )}
                </View>
              ))}
            </ScrollView>
          )}

          {tab === "settings" && (
            <ScrollView showsVerticalScrollIndicator={false}>
              <View style={card}>
                <Text style={{ fontSize: 17, fontWeight: "800", color: "#111827" }}>
                  Préférences de notifications
                </Text>
                <Text style={{ fontSize: 12, color: "#6B7280" }}>
                  Contrôlez les alertes push envoyées sur votre appareil.
                </Text>

                <View style={switchRow}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={{ fontWeight: "700", color: "#111827" }}>Réservations & retraits</Text>
                    <Text style={{ fontSize: 12, color: "#6B7280" }}>
                      Notification lorsqu'une offre est réservée ou annulée.
                    </Text>
                  </View>
                  <Switch
                    value={notifPrefs.notify_reservations}
                    disabled={savingPrefs}
                    trackColor={{ false: "#D1D5DB", true: "#167A55" }}
                    onValueChange={(val) => toggleNotificationPreference("notify_reservations", val)}
                  />
                </View>

                <View style={switchRow}>
                  <View style={{ flex: 1, paddingRight: 10 }}>
                    <Text style={{ fontWeight: "700", color: "#111827" }}>Rappels avant expiration</Text>
                    <Text style={{ fontSize: 12, color: "#6B7280" }}>
                      Alerte automatique 30 minutes avant la fin du créneau de retrait.
                    </Text>
                  </View>
                  <Switch
                    value={notifPrefs.notify_reminders}
                    disabled={savingPrefs}
                    trackColor={{ false: "#D1D5DB", true: "#167A55" }}
                    onValueChange={(val) => toggleNotificationPreference("notify_reminders", val)}
                  />
                </View>
              </View>

              <View style={card}>
                <Text style={{ fontSize: 15, fontWeight: "800", color: "#111827" }}>Sécurité du compte</Text>
                <Text style={{ fontSize: 12, color: "#6B7280" }}>
                  La déconnexion révoque immédiatement toutes vos sessions actives sur l'ensemble de vos appareils.
                </Text>
                <Pressable onPress={logout} style={[primaryBtn, { backgroundColor: "#374151" }]}>
                  <Text style={{ color: "white", fontWeight: "700" }}>Déconnecter tous mes appareils</Text>
                </Pressable>
              </View>
            </ScrollView>
          )}
        </>
      )}
    </SafeAreaView>
  );
}

const centerScreen = { flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#F5F8F6" };
const scannerOverlay = { position: "absolute", bottom: 30, left: 20, right: 20, backgroundColor: "rgba(0,0,0,0.7)", padding: 18, borderRadius: 14, alignItems: "center" };
const headerRow = { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 10 };
const logoText = { fontSize: 26, fontWeight: "800", color: "#167A55" };
const logoutBtn = { backgroundColor: "#E5E7EB", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 };
const impactBar = {
  flexDirection: "row",
  justifyContent: "space-between",
  alignItems: "center",
  backgroundColor: "#DCFCE7",
  paddingHorizontal: 12,
  paddingVertical: 8,
  borderRadius: 10,
  marginBottom: 12
};
const pointsPill = { backgroundColor: "#167A55", paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 };
const warningBanner = { backgroundColor: "#FEF3C7", padding: 10, borderRadius: 8, marginBottom: 8 };
const field = { backgroundColor: "white", padding: 14, borderRadius: 10 };
const inputBordered = { backgroundColor: "#F9FAFB", borderWidth: 1, borderColor: "#E5E7EB", padding: 12, borderRadius: 8 };
const photoPickerBtn = {
  backgroundColor: "#EBF5F0",
  borderWidth: 1,
  borderStyle: "dashed",
  borderColor: "#167A55",
  padding: 12,
  borderRadius: 8,
  alignItems: "center"
};
const card = { backgroundColor: "white", padding: 16, borderRadius: 12, marginTop: 12, gap: 8 };
const primaryBtn = { backgroundColor: "#167A55", padding: 12, borderRadius: 8, alignItems: "center", marginTop: 4 };
const ownOfferTag = { backgroundColor: "#EBF5F0", padding: 10, borderRadius: 8, alignItems: "center", marginTop: 4 };
const tabBtn = { flex: 1, paddingVertical: 10, borderRadius: 8, borderWidth: 1, borderColor: "#167A55", alignItems: "center" };
const tabBtnActive = { backgroundColor: "#167A55" };
const tabText = { color: "#167A55", fontWeight: "700", fontSize: 12 };
const tabTextActive = { color: "white" };
const chip = { flex: 1, paddingVertical: 8, borderRadius: 8, backgroundColor: "#E5E7EB", alignItems: "center" };
const chipActive = { backgroundColor: "#167A55" };
const badge = (bg) => ({ backgroundColor: bg, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6 });
const qrBox = { backgroundColor: "#EBF5F0", padding: 14, borderRadius: 10, marginTop: 4, alignItems: "center", gap: 8 };
const switchRow = { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 8, borderTopWidth: 1, borderTopColor: "#F3F4F6" };
const emptyText = { marginTop: 28, textAlign: "center", color: "#6B7280" };
const chatHeader = { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 16, backgroundColor: "white", borderBottomWidth: 1, borderBottomColor: "#E5E7EB" };
const chatBubble = { maxWidth: "80%", padding: 12, borderRadius: 14 };
const chatBubbleMe = { alignSelf: "flex-end", backgroundColor: "#167A55" };
const chatBubbleOther = { alignSelf: "flex-start", backgroundColor: "#E5E7EB" };
const chatInputRow = { flexDirection: "row", gap: 8, padding: 12, backgroundColor: "white", borderTopWidth: 1, borderTopColor: "#E5E7EB" };