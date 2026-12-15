const MAX_OVERPASS_QUERY_BYTES = 32 * 1024
const MAX_OVERPASS_AREA_COUNT = 20
const MAX_OVERPASS_TOTAL_AREA = 18

function overpassPoiQueryIsValid(query) {
    if (typeof query !== "string" || !query.length || query.length > MAX_OVERPASS_QUERY_BYTES) return false
    if (/[\u0000-\u001f\u007f]/.test(query)) return false
    if (!query.startsWith("[out:json][timeout:100];(") || !query.endsWith(");out center tags;")) return false

    const prefix = "[out:json][timeout:100];("
    const suffix = ");out center tags;"
    const body = query.slice(prefix.length, -suffix.length)
    if (!body.endsWith(";")) return false
    const statements = body.split(";").filter(Boolean)
    if (!statements.length || statements.length % 3 !== 0
        || statements.length / 3 > MAX_OVERPASS_AREA_COUNT) return false

    const amenityTag = '"amenity"~"^(drinking_water|fountain|bar|cafe|restaurant|fast_food|hospital|clinic|pharmacy|place_of_worship|shelter)$"'
    const tourismTag = '"tourism"~"^(viewpoint|alpine_hut|hostel|guest_house)$"'
    const shopTag = '"shop"="bicycle"'
    const bounds = []
    for (let index = 0; index < statements.length; index += 3) {
        const amenity = statements[index].match(/^nwr\[(.+)\]\(([^)]+)\)$/)
        const tourism = statements[index + 1].match(/^nwr\[(.+)\]\(([^)]+)\)$/)
        const shop = statements[index + 2].match(/^nwr\[(.+)\]\(([^)]+)\)$/)
        if (!amenity || !tourism || !shop || amenity[1] !== amenityTag
            || tourism[1] !== tourismTag || shop[1] !== shopTag
            || amenity[2] !== tourism[2] || amenity[2] !== shop[2]) return false
        bounds.push(amenity[2].split(","))
    }
    let totalArea = 0
    for (const values of bounds) {
        if (values.length !== 4
            || !values.every(value => /^-?\d+(?:\.\d+)?$/.test(value))
            || Number(values[0]) < 27.6 || Number(values[0]) > 43.85
            || Number(values[1]) < -18.2 || Number(values[1]) > 4.35
            || Number(values[2]) < 27.6 || Number(values[2]) > 43.85
            || Number(values[3]) < -18.2 || Number(values[3]) > 4.35
            || Number(values[0]) >= Number(values[2])
            || Number(values[1]) >= Number(values[3])) return false
        totalArea += (Number(values[2]) - Number(values[0]))
            * (Number(values[3]) - Number(values[1]))
        if (totalArea > MAX_OVERPASS_TOTAL_AREA) return false
    }
    return true
}

module.exports = { overpassPoiQueryIsValid }
