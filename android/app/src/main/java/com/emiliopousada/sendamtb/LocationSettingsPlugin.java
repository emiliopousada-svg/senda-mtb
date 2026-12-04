package com.emiliopousada.sendamtb;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Lifecycle;
import androidx.lifecycle.LifecycleOwner;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.LocationSettingsRequest;
import com.google.android.gms.common.api.ResolvableApiException;

@CapacitorPlugin(
        name = "LocationSettings",
        permissions = {
                @Permission(
                        strings = {
                                android.Manifest.permission.ACCESS_COARSE_LOCATION,
                                android.Manifest.permission.ACCESS_FINE_LOCATION
                        },
                        alias = "location"
                )
        }
)
public class LocationSettingsPlugin extends Plugin {
    @PluginMethod
    public void checkLocationPermission(PluginCall call) {
        resolveLocationPermission(call);
    }

    @PluginMethod
    public void requestLocationPermission(PluginCall call) {
        if (hasFineLocationPermission()) {
            resolveLocationPermission(call);
            return;
        }
        requestPermissionForAlias("location", call, "locationPermissionResult");
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                android.net.Uri.fromParts("package", getContext().getPackageName(), null));
        startActivityForResult(call, intent, "appSettingsActivityResult");
    }

    @PluginMethod
    public void ensureLocationEnabled(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("No se pudo acceder a los ajustes de ubicación del dispositivo.");
            return;
        }

        LocationRequest locationRequest = LocationRequest.create()
                .setPriority(LocationRequest.PRIORITY_HIGH_ACCURACY)
                .setInterval(10000L)
                .setFastestInterval(5000L);
        LocationSettingsRequest request = new LocationSettingsRequest.Builder()
                .addLocationRequest(locationRequest)
                .setAlwaysShow(true)
                .build();

        LocationServices.getSettingsClient(activity)
                .checkLocationSettings(request)
                .addOnSuccessListener(response -> resolveStatus(call, isLocationEnabled(), true))
                .addOnFailureListener(error -> {
                    if (error instanceof ResolvableApiException) {
                        if (!(activity instanceof LifecycleOwner)
                                || !((LifecycleOwner) activity).getLifecycle().getCurrentState().isAtLeast(Lifecycle.State.RESUMED)) {
                            resolveStatus(call, isLocationEnabled(), true);
                            return;
                        }
                        Intent intent = new Intent(getContext(), LocationSettingsResolutionActivity.class);
                        intent.putExtra(
                                LocationSettingsResolutionActivity.EXTRA_RESOLUTION,
                                ((ResolvableApiException) error).getResolution());
                        startActivityForResult(call, intent, "resolutionActivityResult");
                    } else {
                        resolveStatus(call, isLocationEnabled(), false);
                    }
                });
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS);
        startActivityForResult(call, intent, "settingsActivityResult");
    }

    @ActivityCallback
    private void resolutionActivityResult(PluginCall call, ActivityResult result) {
        if (call != null) resolveStatus(call, isLocationEnabled(), true);
    }

    @ActivityCallback
    private void settingsActivityResult(PluginCall call, ActivityResult result) {
        if (call != null) resolveStatus(call, isLocationEnabled(), false);
    }

    @ActivityCallback
    private void appSettingsActivityResult(PluginCall call, ActivityResult result) {
        if (call != null) resolveLocationPermission(call);
    }

    @PermissionCallback
    private void locationPermissionResult(PluginCall call) {
        if (call != null) resolveLocationPermission(call);
    }

    private boolean hasFineLocationPermission() {
        return ContextCompat.checkSelfPermission(
                getContext(),
                android.Manifest.permission.ACCESS_FINE_LOCATION
        ) == android.content.pm.PackageManager.PERMISSION_GRANTED;
    }

    private void resolveLocationPermission(PluginCall call) {
        JSObject result = new JSObject();
        result.put("fineGranted", hasFineLocationPermission());
        result.put(
                "coarseGranted",
                ContextCompat.checkSelfPermission(
                        getContext(),
                        android.Manifest.permission.ACCESS_COARSE_LOCATION
                ) == android.content.pm.PackageManager.PERMISSION_GRANTED);
        call.resolve(result);
    }

    private void resolveStatus(PluginCall call, boolean enabled, boolean resolutionAvailable) {
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        result.put("resolutionAvailable", resolutionAvailable);
        call.resolve(result);
    }

    private boolean isLocationEnabled() {
        LocationManager manager = (LocationManager) getContext().getSystemService(Context.LOCATION_SERVICE);
        if (manager == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) return manager.isLocationEnabled();
        return manager.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }
}
