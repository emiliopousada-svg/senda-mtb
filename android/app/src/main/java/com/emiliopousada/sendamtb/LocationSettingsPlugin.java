package com.emiliopousada.sendamtb;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.location.LocationManager;
import android.os.Build;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.location.LocationRequest;
import com.google.android.gms.location.LocationServices;
import com.google.android.gms.location.LocationSettingsRequest;
import com.google.android.gms.common.api.ResolvableApiException;

@CapacitorPlugin(name = "LocationSettings")
public class LocationSettingsPlugin extends Plugin {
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
                .addOnSuccessListener(activity, response -> resolveStatus(call, isLocationEnabled(), true))
                .addOnFailureListener(activity, error -> {
                    if (error instanceof ResolvableApiException) {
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
