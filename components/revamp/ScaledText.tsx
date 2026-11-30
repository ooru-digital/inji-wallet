import React from 'react';
import {StyleSheet, Text, TextProps, useWindowDimensions} from 'react-native';

/** Display text (titles, headings) from this size up is capped at HEADING_MAX_SCALE. */
export const HEADING_MIN_SIZE = 22;
export const HEADING_MAX_SCALE = 1.5;

/**
 * How far text of this size may grow with the system font size: the explicit cap if there is
 * one, HEADING_MAX_SCALE for display text, otherwise no cap.
 */
export function fontCap(
  fontSize: number | undefined,
  maxFontSizeMultiplier?: number,
): number | undefined {
  return (
    maxFontSizeMultiplier ??
    ((fontSize ?? 0) >= HEADING_MIN_SIZE ? HEADING_MAX_SCALE : undefined)
  );
}

/**
 * Text that applies the system font size itself instead of leaving it to Android.
 *
 * React Native caches text measurements by font attributes, not by the system font scale or
 * display density, so after the user changes font size or display zoom with the app open, text
 * keeps its old measured size and is cut off. Sizes here are scaled and rounded to whole device
 * pixels, which makes both settings part of the attributes, so the text is measured again.
 *
 * `maxFontSizeMultiplier` caps the growth, as on React Native's own Text. Without one, display text
 * (titles and headings) grows to at most HEADING_MAX_SCALE: at the largest font sizes it otherwise
 * filled the screen and pushed everything else out, while body text keeps growing.
 *
 * With `adjustsFontSizeToFit`, `minimumFontScale` is also sent as `minimumFontSize`: Android's
 * renderer reads only the size, so without it the text could shrink below the intended floor.
 */
export const ScaledText: React.FC<TextProps> = ({
  style,
  maxFontSizeMultiplier,
  ...props
}) => {
  const {fontScale, scale} = useWindowDimensions();
  const flat = StyleSheet.flatten(style) ?? {};
  const cap = fontCap(flat.fontSize, maxFontSizeMultiplier);
  const k = cap ? Math.min(fontScale, cap) : fontScale;
  const toPixels = (size: number) => Math.round(size * k * scale) / scale;
  const scaled = {
    ...(flat.fontSize != null && {fontSize: toPixels(flat.fontSize)}),
    ...(flat.lineHeight != null && {lineHeight: toPixels(flat.lineHeight)}),
  };
  const minimumFontSize =
    props.adjustsFontSizeToFit &&
    props.minimumFontScale != null &&
    flat.fontSize != null
      ? toPixels(flat.fontSize) * props.minimumFontScale
      : undefined;
  return (
    <Text
      {...props}
      {...(minimumFontSize != null && {minimumFontSize})}
      allowFontScaling={false}
      style={[flat, scaled]}
    />
  );
};
