import Ionicons from "@expo/vector-icons/Ionicons";
import { Image } from "expo-image";
import React, { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { COLORS, RADII } from "../constants/theme";
import { assetStore, networkMonitor } from "../services/offline";

export default function Thumbnail({
  uri,
  size = 40,
  icon = "image-outline",
  radius = RADII.sm,
  width,
  height,
}: {
  uri?: string | null;
  size?: number;
  icon?: React.ComponentProps<typeof Ionicons>["name"];
  radius?: number;
  width?: number | `${number}%`;
  height?: number;
}) {
  const isRemote = !!uri && (uri.startsWith("http://") || uri.startsWith("https://"));
  const [resolvedUri, setResolvedUri] = useState<string | null>(() =>
    uri && !isRemote ? uri : null
  );

  useEffect(() => {
    let active = true;
    if (!uri) {
      setResolvedUri(null);
      return;
    }
    if (!uri.startsWith("http://") && !uri.startsWith("https://")) {
      setResolvedUri(uri);
      return;
    }
    setResolvedUri(null);
    assetStore
      .resolveAssetUri(uri)
      .then((localUri) => {
        if (active) setResolvedUri(localUri);
      })
      .catch(() => {
        if (active) setResolvedUri(networkMonitor.isDeviceOnline() ? uri : null);
      });
    return () => {
      active = false;
    };
  }, [uri]);

  const shape = {
    width: width ?? size,
    height: height ?? size,
    borderRadius: radius,
  };
  if (resolvedUri) {
    return (
      <Image
        source={{ uri: resolvedUri }}
        style={shape}
        contentFit="cover"
        transition={150}
      />
    );
  }
  return (
    <View style={[styles.placeholder, shape]}>
      <Ionicons
        name={icon}
        size={(typeof width === "number" ? width : size) * 0.5}
        color={COLORS.textFaint}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  placeholder: {
    backgroundColor: COLORS.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
});
