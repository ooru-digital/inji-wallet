# R8 removes code the app never reaches and renames (obfuscates) the rest, which Google Play
# requires. The packages below are found by name at run time (JNI, reflection, service loaders,
# JSON mapping), so they keep their names. React Native, Expo and most AndroidX libraries ship
# their own rules in their AARs. Stack traces stay readable through mapping.txt, which AGP puts
# in the app bundle for Play Console to use.
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,SourceFile,LineNumberTable

# The app's own native modules, called from JavaScript by name.
-keep class io.mosip.residentapp.** { *; }

# MOSIP and Inji libraries: credential download, verification, rendering, BLE and OpenID4VP
# sharing, secure keystore. They map JSON to classes and load parts of themselves by name.
-keep class io.mosip.** { *; }
-keep class io.inji.** { *; }
-keep class com.reactnativesecurekeystore.** { *; }

# Multipaz: mdoc, CBOR, secure area and presentment (kotlinx.serialization and reflection).
-keep class org.multipaz.** { *; }

# BioChq face SDK and the MediaPipe models it runs through JNI.
-keep class io.ooru.** { *; }
-keep class com.google.mediapipe.** { *; }
-keep class com.google.protobuf.** { *; }

# ICAO DTC passport reading: JMRTD/SCUBA load security-info and LDS classes by OID/name.
-keep class org.jmrtd.** { *; }
-keep class net.sf.scuba.** { *; }
-keep class org.ejbca.cvc.** { *; }
-dontwarn org.jmrtd.**
-dontwarn net.sf.scuba.**
-dontwarn org.ejbca.cvc.**
# JJ2000 (JPEG 2000 portraits). Its display/command-line classes use AWT, which Android lacks.
-keep class jj2000.** { *; }
-keep class colorspace.** { *; }
-keep class icc.** { *; }
-dontwarn jj2000.**
-dontwarn colorspace.**
-dontwarn icc.**
-dontwarn java.awt.**

# Security providers are instantiated by name through java.security.
-keep class org.bouncycastle.** { *; }
-keep class org.spongycastle.** { *; }

# JSON and JSON-LD mapping, and the Spring classes MOSIP's verifier creates by reflection.
-keep class com.fasterxml.jackson.** { *; }
-keep class org.springframework.** { *; }
-keep class com.apicatalog.** { *; }
-keep class com.nimbusds.** { *; }
-keep class com.google.gson.** { *; }

# W3C VC (ldp_vc) verification in MOSIP's vcverifier. JsonLDObject reads each credential and
# proof class's DEFAULT_JSONLD_CONTEXTS / _TYPES / _PREDICATE fields by name; without these rules
# every ldp_vc download fails with "NoSuchFieldException: DEFAULT_JSONLD_PREDICATE".
-keep class foundation.identity.** { *; }
-keep class info.weboftrust.** { *; }
-keep class com.danubetech.** { *; }
# RDF canonicalisation, and Jakarta JSON, whose API loads its implementation by class name.
-keep class io.setl.** { *; }
-keep class jakarta.json.** { *; }
-keep class org.glassfish.json.** { *; }
# Android has org.json built in and always loads its own copy, not the one vcverifier, the
# renderer and pixelpass bundle. Renamed calls (has -> m) then crashed the app at launch with
# NoSuchMethodError.
-keep class org.json.** { *; }
# Ed25519 signatures: lazysodium calls libsodium through JNA, which maps classes by reflection;
# the i2p EdDSA classes are registered as a security provider.
-keep class com.goterl.** { *; }
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class net.i2p.crypto.** { *; }
# JWT (Jackson-mapped models), SD-JWT and CBOR (claim 169 QR) used alongside verification.
-keep class io.fusionauth.** { *; }
-keep class com.authlete.** { *; }
-keep class co.nstant.in.** { *; }
-keep class com.upokecenter.** { *; }

-keepclassmembers,allowobfuscation class * {
    @com.google.gson.annotations.SerializedName <fields>;
}

# kotlinx.serialization looks up generated serializers by name.
-keepclassmembers class * {
    *** Companion;
}
-keepclasseswithmembers class * {
    kotlinx.serialization.KSerializer serializer(...);
}

# Classes that the libraries reference but never load on Android (server, desktop and build-time
# parts). Without these R8 stops at the missing classes.
-dontwarn **
