const normalizeLiveLocationName = (e) => {
    if (e.hasSuperuserAuth()) return e.next();
    if (!e.auth) throw new BadRequestError("Inicia sesión para compartir tu posición.");
    if (e.record.getString("owner") !== e.auth.id) {
        throw new BadRequestError("El propietario de la posición no coincide con la sesión.");
    }
    const groupId = e.record.getString("groupCode");
    if (!groupId) throw new BadRequestError("Elige un grupo activo para compartir tu posición.");
    let memberships;
    try {
        memberships = $app.findRecordsByFilter(
            "mtb_group_members",
            "group = {:group} && user = {:user}",
            "",
            1,
            0,
            { group: groupId, user: e.auth.id }
        );
    } catch (error) {
        throw new BadRequestError("No se pudo verificar la pertenencia al grupo.");
    }
    if (!memberships.length) {
        throw new BadRequestError("Solo puedes compartir tu posición con un grupo al que perteneces.");
    }

    let user;
    try { user = $app.findRecordById("users", e.auth.id); }
    catch (error) { throw new BadRequestError("No se pudo encontrar la cuenta del propietario."); }
    const nickname = user.getString("nickname").trim();
    if (!nickname) throw new BadRequestError("Configura un apodo antes de compartir tu posición.");
    e.record.set("name", nickname);
    e.next();
};

onRecordCreateRequest(normalizeLiveLocationName, "live_locations");
onRecordUpdateRequest(normalizeLiveLocationName, "live_locations");
