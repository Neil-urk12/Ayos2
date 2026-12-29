import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Linking,
  type LayoutChangeEvent,
  type ScrollViewInstance,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Button } from '../components/ayos/button';
import { FormMessage } from '../components/ayos/form-message';
import { Icon } from '../components/ayos/icon';
import { PlacePreview } from '../components/ayos/place-preview';
import { HeaderNote, ScreenHeader } from '../components/ayos/screen-header';
import { fonts, radius, type } from '../constants/design';
import {
  categoryLabels,
  categoryOrder,
  formatTime,
  isStarted,
  type DraftPhoto,
} from '../data/reports';
import { useAuth } from '../data/auth-store';
import { MAX_PHOTOS } from '../data/reports-feed';
import { feed, useAction, useFeed, useUserPosition } from '../data/reports-store';
import { useTheme } from '../data/theme-store';
import { PINNED_ACCURACY, placeAt, useCurrentPlace } from '../lib/location';
import { openPinPicker, useOnPinPicked } from '../lib/pin-picker';
import { showSent } from '../lib/show-sent';

/** In the order they appear, so Continue scrolls to the first missing one. */
const REQUIRED_FIELDS = ['photo', 'category', 'location', 'description'] as const;
type RequiredField = (typeof REQUIRED_FIELDS)[number];

// Photos are shrunk again before they're sent (lib/photos.ts), so full quality isn't needed.
const PICKER_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  quality: 0.6,
  exif: false,
};

/** Opens the camera, or the photo library when `fromLibrary`; null if cancelled or refused. */
async function pickPhoto(fromLibrary: boolean): Promise<DraftPhoto | null> {
  if (!fromLibrary) {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Camera access needed',
        'Allow camera access in Settings to take a photo, or choose one from your library.',
      );
      return null;
    }
  }
  const result = fromLibrary
    ? await ImagePicker.launchImageLibraryAsync(PICKER_OPTIONS)
    : await ImagePicker.launchCameraAsync(PICKER_OPTIONS);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  return {
    uri: asset.uri,
    width: asset.width,
    height: asset.height,
    takenAt: formatTime(new Date()),
  };
}

export default function CreateReportScreen() {
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const userPosition = useUserPosition();
  const { isGuest } = useAuth();
  // Kept outside this screen, so that it's still there after going back, or signing in again.
  const { photos, category, description, danger, place } = useFeed((state) => state.draft);

  // FR-04: the report's location is the device's GPS fix, read when the form opens. A report they've
  // started keeps the one it has: they may have left the spot since.
  useEffect(() => {
    if (!isStarted(feed.getState().draft)) feed.editDraft({ place: null });
  }, []);
  const { state: placeState, retry: retryPlace } = useCurrentPlace(!isGuest && !place);
  const gpsPlace = placeState.status === 'ready' ? placeState.place : null;
  useEffect(() => {
    if (gpsPlace) feed.editDraft({ place: gpsPlace });
  }, [gpsPlace]);
  // FR-04: "or from a pin the user moves on the map". A pinned spot replaces the GPS fix.
  const pinned = place?.accuracy === PINNED_ACCURACY;
  const [pinning, setPinning] = useState(false);
  useOnPinPicked((position) => {
    setPinning(true);
    placeAt(position, PINNED_ACCURACY)
      .then((place) => feed.editDraft({ place }))
      .finally(() => setPinning(false));
  });
  const movePin = () => openPinPicker(place ?? userPosition);
  const useGps = () => {
    feed.editDraft({ place: null });
    retryPlace();
  };

  // FR-22: every required field is checked on Continue; missing ones are highlighted and
  // nothing is saved. Errors show only after the first Continue, then update as fields fill.
  const [showErrors, setShowErrors] = useState(false);
  const missing: Partial<Record<RequiredField, string>> = {};
  if (photos.length === 0) missing.photo = 'Add at least one photo.';
  if (category === null) missing.category = 'Choose what the problem is.';
  if (place === null) {
    missing.location = pinning
      ? 'Wait for the pinned address to load.'
      : placeState.status === 'loading'
        ? 'Wait for your location to load, or tap Move pin to set it on the map.'
        : 'Turn on location, or tap Set on map to place the pin yourself.';
  }
  if (!description.trim()) missing.description = 'Describe the problem in a few words.';
  const errors = showErrors ? missing : {};
  const invalid = [styles.invalid, { borderColor: colors.danger }];
  const { busy, error, run } = useAction('Couldn’t send your report');
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Where each required field sits in the form, so Continue can scroll to the first missing one.
  const [fieldY, setFieldY] = useState<Partial<Record<RequiredField, number>>>({});
  const trackY = (field: RequiredField) => (event: LayoutChangeEvent) => {
    const y = event.nativeEvent.layout.y;
    setFieldY((current) => (current[field] === y ? current : { ...current, [field]: y }));
  };

  // Guests can't send reports, so say so up front.
  if (isGuest) {
    return (
      <View style={[styles.screen, { backgroundColor: colors.background }]}>
        <ScreenHeader title="New report" />
        <View style={styles.guest}>
          <Icon name="user" size={26} color={colors.primary} />
          <Text
            style={[styles.guestText, { color: colors.textSecondary }]}
            accessibilityRole="alert"
          >
            Guests can browse reports but can’t send or join one. To report a problem, sign out and
            create an account.
          </Text>
        </View>
      </View>
    );
  }

  const locationName = [styles.locationName, { color: colors.text }];
  const locationMeta = [styles.locationMeta, { color: colors.textSecondary }];

  const addPhoto = (fromLibrary: boolean) => {
    pickPhoto(fromLibrary)
      .then((photo) => {
        const { photos } = feed.getState().draft;
        if (photo) feed.editDraft({ photos: [...photos, photo].slice(0, MAX_PHOTOS) });
      })
      .catch((error) => {
        console.warn('[create-report] Could not add photo:', error);
        Alert.alert('Couldn’t add the photo', 'Please try again.');
      });
  };

  const choosePhotoSource = () => {
    // The camera isn't available in the browser, and web alerts have no buttons.
    if (Platform.OS === 'web') {
      addPhoto(true);
      return;
    }
    Alert.alert('Add a photo', undefined, [
      { text: 'Take photo', onPress: () => addPhoto(false) },
      { text: 'Choose from library', onPress: () => addPhoto(true) },
      { text: 'Cancel', style: 'cancel' },
    ]);
  };

  const removePhoto = (photo: DraftPhoto) => {
    // Not from `photos`: one may have been added while the question was on the screen.
    const remove = () =>
      feed.editDraft({ photos: feed.getState().draft.photos.filter((other) => other !== photo) });
    if (Platform.OS === 'web') {
      remove();
      return;
    }
    Alert.alert('Remove this photo?', undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: remove },
    ]);
  };

  const send = () => {
    // FR-22: highlight what's missing and don't save; scroll to the first missing field.
    const firstMissing = REQUIRED_FIELDS.find((field) => missing[field]);
    if (firstMissing) {
      setShowErrors(true);
      const y = fieldY[firstMissing];
      if (y !== undefined) scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
      return;
    }
    run(async () => {
      if ((await feed.findSimilar()).length > 0) router.push('/duplicate-check');
      else showSent(await feed.send());
    });
  };

  return (
    <View style={[styles.screen, { backgroundColor: colors.background }]}>
      <ScreenHeader title="New report" right={<HeaderNote>Draft saved</HeaderNote>} />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          ref={scrollRef}
          // What's being sent can't be changed any more.
          pointerEvents={busy ? 'none' : 'auto'}
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {/* FR-14: safe-reporting reminder, before anything else on the form. */}
          <View
            style={[styles.safety, { backgroundColor: colors.primarySoft }]}
            accessibilityRole="alert"
          >
            <Icon name="shield" size={22} color={colors.primary} />
            <View style={styles.safetyText}>
              <Text style={[styles.safetyTitle, { color: colors.text }]}>
                Report only when it’s safe
              </Text>
              <Text style={[styles.safetyBody, { color: colors.textSecondary }]}>
                Pull over before using your phone, and stay off the road while taking photos.
              </Text>
            </View>
          </View>

          <View style={styles.field} onLayout={trackY('photo')}>
            <FieldLabel required invalid={!!errors.photo}>
              Photo
            </FieldLabel>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.photos}
            >
              {photos.map((photo, index) => (
                <Pressable
                  key={photo.uri}
                  accessibilityRole="button"
                  accessibilityLabel={`Photo ${index + 1}, taken ${photo.takenAt}`}
                  accessibilityHint="Removes this photo"
                  onPress={() => removePhoto(photo)}
                  style={({ pressed }) => [
                    styles.photo,
                    { backgroundColor: colors.photo },
                    pressed && styles.pressed,
                  ]}
                >
                  <Image
                    source={{ uri: photo.uri }}
                    style={StyleSheet.absoluteFill}
                    contentFit="cover"
                  />
                  <Text style={[styles.photoBadge, { backgroundColor: colors.photoBadge }]}>
                    Taken {photo.takenAt}
                  </Text>
                </Pressable>
              ))}
              {photos.length < MAX_PHOTOS && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={photos.length === 0 ? 'Add a photo' : 'Add another angle'}
                  onPress={choosePhotoSource}
                  style={({ pressed }) => [
                    styles.addPhoto,
                    { borderColor: errors.photo ? colors.danger : colors.borderDashed },
                    pressed && styles.pressed,
                  ]}
                >
                  <Icon name="camera" size={26} color={colors.textSecondary} />
                  <Text style={[styles.addPhotoText, { color: colors.textSecondary }]}>
                    {photos.length === 0 ? 'Add photo' : 'Add angle'}
                  </Text>
                </Pressable>
              )}
            </ScrollView>
            <FieldError text={errors.photo} />
            <Text style={[styles.hint, { color: colors.textMuted }]}>
              Avoid faces and plate numbers. Up to 3 photos. Tap a photo to remove it.
            </Text>
          </View>

          <View style={styles.field} onLayout={trackY('category')}>
            <FieldLabel required invalid={!!errors.category}>
              What&apos;s the problem?
            </FieldLabel>
            <View style={styles.categories} accessibilityRole="radiogroup">
              {categoryOrder.map((option) => {
                const selected = category === option;
                return (
                  <Pressable
                    key={option}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    onPress={() => feed.editDraft({ category: option })}
                    style={[
                      styles.category,
                      { borderColor: colors.borderStrong, backgroundColor: colors.surface },
                      errors.category && invalid,
                      selected && [
                        styles.categorySelected,
                        { borderColor: colors.primary, backgroundColor: colors.primarySoft },
                      ],
                    ]}
                  >
                    <Text
                      style={[
                        styles.categoryText,
                        { color: selected ? colors.onPrimarySoft : colors.text },
                        selected && styles.categoryTextSelected,
                      ]}
                    >
                      {categoryLabels[option]}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <FieldError text={errors.category} />
          </View>

          <View style={styles.field} onLayout={trackY('location')}>
            <FieldLabel required invalid={!!errors.location}>
              Location
            </FieldLabel>
            <View
              style={[
                styles.locationCard,
                { borderColor: colors.border, backgroundColor: colors.surface },
                errors.location && invalid,
              ]}
            >
              <PlacePreview
                coordinate={place ? { latitude: place.latitude, longitude: place.longitude } : null}
              />
              <View style={styles.locationRow} accessibilityLiveRegion="polite">
                {pinning ? (
                  <>
                    <ActivityIndicator color={colors.primary} />
                    <Text style={[locationMeta, styles.locationText]}>
                      Getting the pinned address…
                    </Text>
                  </>
                ) : pinned ? (
                  <>
                    <View style={styles.locationText}>
                      <Text style={locationName}>
                        {place.street}, {place.area}
                      </Text>
                      <Text style={locationMeta}>Pinned on the map</Text>
                    </View>
                    <Button
                      label="Use GPS"
                      variant="secondary"
                      size="md"
                      onPress={useGps}
                      style={styles.adjust}
                    />
                  </>
                ) : place ? (
                  <>
                    <View style={styles.locationText}>
                      <Text style={locationName}>
                        {place.street}, {place.area}
                      </Text>
                      <Text style={locationMeta}>
                        From GPS · accurate to about {place.accuracy} m
                      </Text>
                    </View>
                    <Button
                      label="Refresh"
                      variant="secondary"
                      size="md"
                      onPress={useGps}
                      style={styles.adjust}
                    />
                  </>
                ) : placeState.status === 'loading' || placeState.status === 'ready' ? (
                  <>
                    <ActivityIndicator color={colors.primary} />
                    <Text style={[locationMeta, styles.locationText]}>Finding your location…</Text>
                    {/* A GPS fix can take a while indoors; let the user start over. */}
                    <Button
                      label="Try again"
                      variant="secondary"
                      size="md"
                      onPress={retryPlace}
                      style={styles.adjust}
                    />
                  </>
                ) : (
                  <>
                    <View style={styles.locationText}>
                      <Text style={locationName} accessibilityRole="alert">
                        {placeState.status === 'denied'
                          ? 'Location is off for Ayos'
                          : 'Couldn’t get your location'}
                      </Text>
                      <Text style={locationMeta}>
                        {placeState.status === 'denied'
                          ? 'Allow location, or set the spot on the map below.'
                          : 'Turn on location services, or set the spot on the map below.'}
                      </Text>
                    </View>
                    <Button
                      label={placeState.status === 'denied' ? 'Settings' : 'Try again'}
                      variant="secondary"
                      size="md"
                      onPress={() =>
                        placeState.status === 'denied'
                          ? Linking.openSettings().catch(() => retryPlace())
                          : retryPlace()
                      }
                      style={styles.adjust}
                    />
                  </>
                )}
              </View>
              <View style={styles.pinRow}>
                <Button
                  label={place ? 'Move pin on the map' : 'Set on map'}
                  variant="secondary"
                  size="md"
                  onPress={movePin}
                  disabled={pinning}
                  style={styles.pinButton}
                />
              </View>
            </View>
            <FieldError text={errors.location} />
          </View>

          <View style={styles.field} onLayout={trackY('description')}>
            <FieldLabel required invalid={!!errors.description}>
              Short description
            </FieldLabel>
            <TextInput
              value={description}
              onChangeText={(text) => feed.editDraft({ description: text })}
              editable={!busy}
              placeholder="Size, landmarks, how it affects people"
              placeholderTextColor={colors.placeholder}
              accessibilityLabel="Short description"
              multiline
              maxLength={280}
              style={[
                styles.description,
                {
                  borderColor: colors.borderStrong,
                  backgroundColor: colors.surface,
                  color: colors.text,
                },
                errors.description && invalid,
              ]}
            />
            <FieldError text={errors.description} />
          </View>

          <View
            style={[
              styles.dangerCard,
              { borderColor: colors.border, backgroundColor: colors.surface },
            ]}
          >
            <View style={styles.dangerText}>
              <Text style={[styles.dangerTitle, { color: colors.text }]}>
                Is it a danger to people right now?
              </Text>
              <Text style={[styles.dangerMeta, { color: colors.textSecondary }]}>
                Helps the LGU judge public safety impact
              </Text>
            </View>
            <Switch
              value={danger}
              onValueChange={(value) => feed.editDraft({ danger: value })}
              accessibilityLabel="Danger to people right now"
              trackColor={{ false: colors.borderStrong, true: colors.primary }}
              thumbColor={danger ? colors.onPrimary : '#FFFFFF'}
              ios_backgroundColor={colors.borderStrong}
            />
          </View>
        </ScrollView>

        <View
          style={[
            styles.footer,
            {
              paddingBottom: Math.max(insets.bottom, 16),
              backgroundColor: colors.surface,
              borderTopColor: colors.borderStrong,
            },
          ]}
        >
          {showErrors && Object.keys(missing).length > 0 ? (
            <FormMessage tone="error" text="Fill in the highlighted fields to continue." />
          ) : null}
          {error ? <FormMessage tone="error" text={`${error} What you filled in is still here.`} /> : null}
          <Button label={busy ? 'Sending…' : 'Continue'} onPress={send} disabled={busy} />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

function FieldLabel({
  children,
  required,
  invalid,
}: {
  children: string;
  required?: boolean;
  invalid?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Text style={[styles.label, { color: invalid ? colors.danger : colors.text }]}>
      {children}
      {required ? <Text style={{ color: colors.danger }}> *</Text> : null}
    </Text>
  );
}

/** Why a required field is missing, shown under it (FR-22). */
function FieldError({ text }: { text?: string }) {
  const { colors } = useTheme();
  if (!text) return null;
  return (
    <View style={styles.fieldError} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <Icon name="alert" size={15} color={colors.danger} />
      <Text style={[styles.fieldErrorText, { color: colors.danger }]}>{text}</Text>
    </View>
  );
}

const PHOTO_WIDTH = 150;
const PHOTO_HEIGHT = 112;

const styles = StyleSheet.create({
  screen: { flex: 1 },
  flex: { flex: 1 },
  guest: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 14 },
  guestText: { ...type.body, textAlign: 'center', maxWidth: 280 },
  content: { padding: 16, paddingTop: 20, gap: 26 },
  safety: {
    flexDirection: 'row',
    gap: 12,
    padding: 14,
    borderRadius: radius.lg,
  },
  safetyText: { flex: 1, gap: 2 },
  safetyTitle: { fontFamily: fonts.semibold, fontSize: 15.5 },
  safetyBody: { ...type.meta, fontSize: 14, lineHeight: 19 },
  field: { gap: 10 },
  label: { ...type.label, fontSize: 16 },
  invalid: { borderWidth: 1.5 },
  fieldError: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  fieldErrorText: { ...type.small, fontSize: 13.5, flex: 1 },
  photos: { gap: 10 },
  photo: {
    width: PHOTO_WIDTH,
    height: PHOTO_HEIGHT,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  photoBadge: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    overflow: 'hidden',
    paddingHorizontal: 7,
    paddingVertical: 3,
    borderRadius: 6,
    color: '#FFFFFF',
    fontFamily: fonts.semibold,
    fontSize: 13,
  },
  addPhoto: {
    width: 112,
    height: PHOTO_HEIGHT,
    borderRadius: 14,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  addPhotoText: {
    fontFamily: fonts.medium,
    fontSize: 15,
  },
  pressed: { opacity: 0.6 },
  hint: { ...type.small, fontSize: 13.5 },
  categories: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  category: {
    flexBasis: '47%',
    flexGrow: 1,
    height: 48,
    borderRadius: radius.md,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  categorySelected: { borderWidth: 2 },
  categoryText: {
    fontFamily: fonts.medium,
    fontSize: 15.5,
  },
  categoryTextSelected: { fontFamily: fonts.semibold },
  pinRow: {
    paddingHorizontal: 14,
    paddingBottom: 14,
  },
  pinButton: { alignSelf: 'stretch' },
  locationCard: {
    borderRadius: radius.lg,
    borderWidth: 1,
    overflow: 'hidden',
  },
  locationRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    paddingLeft: 12,
  },
  locationText: { flex: 1, gap: 2 },
  locationName: {
    fontFamily: fonts.semibold,
    fontSize: 16,
  },
  locationMeta: { ...type.meta, fontSize: 13.5 },
  adjust: { paddingHorizontal: 12 },
  description: {
    minHeight: 60,
    maxHeight: 140,
    paddingHorizontal: 13,
    paddingTop: 11,
    paddingBottom: 11,
    borderRadius: radius.md,
    borderWidth: 1,
    fontFamily: fonts.regular,
    fontSize: 16,
    lineHeight: 21,
    textAlignVertical: 'top',
  },
  dangerCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: radius.lg,
    borderWidth: 1,
  },
  dangerText: { flex: 1, gap: 2 },
  dangerTitle: { fontFamily: fonts.semibold, fontSize: 16 },
  dangerMeta: { ...type.meta, fontSize: 14 },
  footer: {
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
