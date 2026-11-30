function enforcePublicAvatarConsent(e) {
    if (!e.record.getBool("avatarPublic")) {
        e.record.set("publicAvatar", "")
    }
    e.next()
}

onRecordCreateRequest(enforcePublicAvatarConsent, "users")
onRecordUpdateRequest(enforcePublicAvatarConsent, "users")
