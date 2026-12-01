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
import * as ImagePicker from "expo-image-picker";
import { CameraView, useCameraPermissions } from "expo-camera";
import QRCode from "react-native-qrcode-svg";
import api, { setOnUnauthorized } from "./src/services/api";
import * as Notifications from "expo-notifications";
import * as Device from "expo-device";
import { FEATURES } from "./src/config/features";

// Permet d'afficher la notification même si l'application est ouverte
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
  const [authMode, setAuthMode] = useState("login"); // "login" | "register"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState("");
  const [role, setRole] = useState("particulier"); // "particulier" | "commercant" | "association"
  const [siret, setSiret] = useState("");
  const [businessAddress, setBusinessAddress] = useState("");

  const [user, setUser] = useState(null);
  const [stats, setStats] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [tab, setTab] = useState("offers"); // "offers" | "reservations" | "give" | "settings"
  const [offers, setOffers] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [myDonations, setMyDonations] = useState([]);

  // Mode GPS vs Sans GPS
  const [gpsMode, setGpsMode] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterCategory, setFilterCategory] = useState("all");

  // Préférences de notifications
  const [notifPrefs, setNotifPrefs] = useState({
    notify_reservations: true,
    notify_reminders: true
  });
  const [savingPrefs, setSavingPrefs] = useState(false);

  // Formulaire de publication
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
  const [selectedPhoto, setSelectedPhoto] = useState(null); // { uri, mimeType }
  const [publishing, setPublishing] = useState(false);

  // Validation QR & Caméra
  const [qrInput, setQrInput] = useState("");
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanLocked, setScanLocked] = useState(false);
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();

  // Messagerie intégrée (Chat C2C)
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
    });
  }, []);
}