# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.2.x | Yes |
| < 0.2 | No |

## Reporting a vulnerability

Report vulnerabilities privately through **Security > Report a vulnerability** in this repository. If private reporting is unavailable, contact the maintainer through their GitHub profile. Include the affected app version, impact, and steps to reproduce. Avoid posting exploit details publicly before a fix is available.

## Data access review

This repository contains PocketBase hooks but no collection exports, live
database rules, or deployed server. Do not treat the hooks or client checks as
the complete access-control boundary. Configure and verify the rules on a new,
independent PocketBase instance before enabling sync. The expected collection
set and access boundaries are documented in [POCKETBASE.md](POCKETBASE.md).

If community routes are enabled, their tracks are public data. The client
trims 150 m from both ends before upload and the route hook trims a further
150 m from the received track before storing it, so the effective endpoint
reduction is approximately 300 m at each original end. Routes shorter than
about 600 m may therefore be rejected. The client can additionally exclude
up to five locally stored 200 m privacy zones, clipping the public geometry
and omitting POIs/photos inside them; zone centers are not sent to PocketBase.
These controls reduce location exposure but do not guarantee anonymity. Map
tile requests can still reveal the visible area to the map provider. The
client resizes and re-encodes photos, and the hook rejects uploaded JPEGs with
EXIF/XMP, IPTC, or comment metadata. Photos uploaded before this validation
was deployed are not cleaned automatically and may need a separate review.

The API bearer token supports persistent sign-in. Native Android builds
store it using platform secure storage; existing native sessions are migrated
from `localStorage` after the secure write succeeds. Web builds keep the token
in `sessionStorage` for the browser tab and migrate any legacy token out of
`localStorage`. JavaScript running in the app origin can still access the token
while that session is open. The app applies a Content Security Policy that
blocks inline scripts and loads application libraries locally, but this does
not protect against every form of same-origin script execution. Because
PocketBase servers and map providers are configurable, the policy permits HTTPS
connections and images; it is not a complete boundary against data
exfiltration. API requests also bypass browser caches and reject redirects to
avoid persisting private API responses or following unexpected redirects.

Profile fields such as email, age, weight, avatar, and `groupCode` must not be
publicly listable, and only the authenticated owner should be able to update
their profile. Also verify HTTPS, admin credentials, backups, and PocketBase
version on the new server. No server credentials or user data are stored in
this repository.
