// Every garment in Sakuragaoka: what it is, what it is made of, front and back, and where it is sold.
// Detailed like a costume sheet (fabric, colour, sheen, opacity, details) but fixed: Yuki buys and wears them,
// he doesn't design them. Closet.js keeps what he owns and wears; the meta-NPC reads the same specs.

// Layers, inside out. A dress covers the top and bottom slots; everything else stacks.
export let SLOTS = [
  { key: 'bra', label: 'Bra', group: 'lingerie', icon: 'nf-md-heart' },
  { key: 'panties', label: 'Panties', group: 'lingerie', icon: 'nf-md-heart_outline' },
  { key: 'legwear', label: 'Legwear', group: 'legwear', icon: 'nf-md-shoe_ballet' },
  { key: 'dress', label: 'Dress', group: 'dresses', icon: 'nf-md-human_female_dance' },
  { key: 'top', label: 'Top', group: 'tops', icon: 'nf-md-tshirt_crew' },
  { key: 'bottom', label: 'Bottom', group: 'bottoms', icon: 'nf-md-shape_square_rounded_plus' },
  { key: 'outer', label: 'Outerwear', group: 'outer', icon: 'nf-md-coat_rack' },
  { key: 'feet', label: 'Shoes', group: 'shoes', icon: 'nf-md-shoe_heel' },
  { key: 'neck', label: 'Neck', group: 'accessories', icon: 'nf-md-necklace' },
  { key: 'ears', label: 'Ears', group: 'accessories', icon: 'nf-md-diamond_stone' },
  { key: 'hair', label: 'Hair', group: 'accessories', icon: 'nf-md-bow_tie' },
  { key: 'hands', label: 'Hands', group: 'accessories', icon: 'nf-md-hand_back_left' },
];
export let SLOT = Object.fromEntries(SLOTS.map(s => [s.key, s]));

// Wardrobe filters.
export let GROUPS = [
  { key: 'all', label: 'All', icon: 'nf-md-hanger' },
  { key: 'tops', label: 'Tops', icon: 'nf-md-tshirt_crew' },
  { key: 'bottoms', label: 'Bottoms', icon: 'nf-md-shape_square_rounded_plus' },
  { key: 'dresses', label: 'Dresses', icon: 'nf-md-human_female_dance' },
  { key: 'outer', label: 'Outerwear', icon: 'nf-md-coat_rack' },
  { key: 'lingerie', label: 'Lingerie', icon: 'nf-md-heart' },
  { key: 'legwear', label: 'Legwear', icon: 'nf-md-shoe_ballet' },
  { key: 'shoes', label: 'Shoes', icon: 'nf-md-shoe_heel' },
  { key: 'accessories', label: 'Accessories', icon: 'nf-md-necklace' },
];

// Slots he may change anywhere (a choker, a jacket off); the rest need a changing place or a fitting room.
export let FREE_SLOTS = ['neck', 'ears', 'hair', 'hands', 'outer'];

export let STORES = {
  ribbon: { name: 'Ribbon Room', place: 'town.shopping', blurb: 'A pastel boutique of frills, knits and things a little too short.', icon: 'nf-md-bow_tie' },
  lace: { name: 'Lace Secret', place: 'town.shopping', blurb: 'The lingerie shop, with a curtained back corner for the bolder stock.', icon: 'nf-md-heart' },
  hoshi: { name: 'Hoshi Mart', place: 'town.konbini', blurb: 'The hosiery rack by the magazines.', icon: 'nf-md-store' },
};

// One side of a garment. Back defaults to the front.
let side = (fabric, color, o = {}) => ({ fabric, color, secondary_color: '', pattern: 'plain', sheen: 'matte', opacity: 'opaque', texture: 'smooth', details: [], ...o });
let g = (id, name, slot, type, price, store, o) => {
  let front = o.front;
  let back = { ...front, details: [], ...(o.back || {}) };
  return { id, name, slot, type, price, store, tags: [], fit: 'fitted', coverage: 'moderate', icon: SLOT[slot].icon, swatch: ['#ffd1e8', '#ffffff'], ...o, front, back };
};

export let CATALOG = [
  // ---- starter clothes (already in his closet) ----
  g('hoodie_pink', 'Oversized pink hoodie', 'outer', 'hoodie', 0, null, { tags: ['cozy', 'campus'], fit: 'oversized', coverage: 'full', swatch: ['#ffb3d6', '#ffe3f1'], front: side('brushed fleece', 'bubblegum pink', { texture: 'soft', details: ['kangaroo pocket', 'bunny-ear hood', 'sleeves past the fingertips'] }), back: { details: ['bunny tail pom-pom'] } }),
  g('tee_white', 'White baby tee', 'top', 'baby tee', 0, null, { tags: ['casual'], fit: 'snug', coverage: 'low', swatch: ['#ffffff', '#ffe3f1'], front: side('cotton jersey', 'white', { details: ['tiny pink heart print', 'cropped above the navel'] }) }),
  g('shirt_white', 'Crisp white shirt', 'top', 'button-up shirt', 0, null, { tags: ['campus', 'preppy'], coverage: 'full', swatch: ['#ffffff', '#eef4ff'], front: side('cotton poplin', 'white', { details: ['peter pan collar', 'pearl buttons'] }) }),
  g('vest_navy', 'Navy sweater vest', 'outer', 'sweater vest', 0, null, { tags: ['campus', 'preppy'], coverage: 'moderate', swatch: ['#2b3a67', '#ffffff'], front: side('fine knit', 'navy blue', { texture: 'ribbed', secondary_color: 'white', details: ['cable knit', 'white stripe at the V-neck'] }) }),
  g('sweater_crop', 'Cropped angora sweater', 'top', 'cropped sweater', 0, null, { tags: ['cute', 'femboy'], fit: 'relaxed', coverage: 'low', swatch: ['#fff0f7', '#ffb3d6'], front: side('angora knit', 'baby pink', { texture: 'fluffy', details: ['puff sleeves', 'cropped high on the ribs'] }) }),
  g('crop_black', 'Black ribbed crop top', 'top', 'crop top', 0, null, { tags: ['casual', 'town'], fit: 'skin-tight', coverage: 'low', swatch: ['#1f1f24', '#4a4a55'], front: side('ribbed knit', 'black', { texture: 'ribbed', details: ['square neckline', 'a sliver of tummy'] }) }),
  g('shorts_pleated', 'Pleated grey shorts', 'bottom', 'pleated shorts', 0, null, { tags: ['campus', 'preppy'], coverage: 'moderate', swatch: ['#9aa0ad', '#d9dce3'], front: side('wool blend', 'charcoal grey', { pattern: 'pleats', details: ['pressed pleats', 'above the knee'] }) }),
  g('skirt_pleated_pink', 'Pink pleated skirt', 'bottom', 'pleated mini skirt', 0, null, { tags: ['cute', 'femboy'], fit: 'flowy', coverage: 'low', swatch: ['#ff8cc6', '#ffd1e8'], front: side('crepe', 'hot pink', { pattern: 'pleats', details: ['knife pleats', 'twirls when he spins'] }) }),
  g('jeans_boyfriend', 'Boyfriend jeans', 'bottom', 'jeans', 0, null, { tags: ['casual', 'town'], fit: 'relaxed', coverage: 'full', swatch: ['#7fa7d8', '#c9dcf2'], front: side('denim', 'light wash blue', { texture: 'worn', details: ['rolled cuffs', 'ripped knee'] }) }),
  g('lbd', 'Little black dress', 'dress', 'bodycon mini dress', 0, null, { tags: ['night', 'sexy'], fit: 'body-hugging', coverage: 'low', swatch: ['#111114', '#3b3b44'], front: side('stretch crepe', 'jet black', { sheen: 'soft luster', details: ['sweetheart neckline', 'thin spaghetti straps'] }), back: { details: ['low scooped back', 'hidden zip'] } }),
  g('maid_dress', 'Frilly maid dress', 'dress', 'maid dress', 0, null, { tags: ['cosplay', 'sexy'], fit: 'fitted', coverage: 'moderate', swatch: ['#1a1a1f', '#ffffff'], front: side('cotton sateen', 'black', { secondary_color: 'white', sheen: 'soft satin', details: ['white lace-trimmed apron', 'puff sleeves', 'petticoat frills'] }), back: { details: ['big apron bow at the small of the back'] } }),
  g('socks_knee_navy', 'Navy knee socks', 'legwear', 'knee socks', 0, null, { tags: ['campus', 'preppy'], fit: 'snug', coverage: 'moderate', swatch: ['#2b3a67', '#4a5a8a'], front: side('cotton rib', 'navy blue', { texture: 'ribbed' }) }),
  g('thighhigh_stripe', 'Striped thigh-high socks', 'legwear', 'thigh-high socks', 990, 'hoshi', { tags: ['cute', 'femboy'], fit: 'snug', coverage: 'extended', swatch: ['#ff8cc6', '#ffffff'], front: side('cotton knit', 'pink', { secondary_color: 'white', pattern: 'stripes', details: ['ribbed top band', 'a little squish at the thigh'] }) }),
  g('tights_sheer_black', 'Sheer black tights', 'legwear', 'pantyhose', 650, 'hoshi', { tags: ['night', 'sexy'], fit: 'skin-tight', coverage: 'full', swatch: ['#2a2a30', '#6b6b78'], front: side('sheer nylon', 'black', { opacity: 'sheer', sheen: 'slight gloss', texture: 'fine' }) }),
  g('stockings_white', 'White lace-top stockings', 'legwear', 'stay-up stockings', 1800, 'lace', { tags: ['cosplay', 'sexy'], fit: 'skin-tight', coverage: 'extended', swatch: ['#ffffff', '#f3e8f0'], front: side('sheer nylon', 'white', { opacity: 'semi-sheer', details: ['floral lace top band', 'silicone grip'] }) }),
  g('briefs_cotton_pink', 'Pink cotton briefs', 'panties', 'briefs', 0, null, { tags: ['cute'], coverage: 'moderate', swatch: ['#ffc2df', '#ffffff'], front: side('cotton jersey', 'baby pink', { details: ['tiny satin bow at the waist'] }) }),
  g('briefs_cotton_white', 'White cotton briefs', 'panties', 'briefs', 0, null, { tags: ['basic'], coverage: 'moderate', swatch: ['#ffffff', '#f2f2f2'], front: side('cotton jersey', 'white', {}) }),
  g('bralette_white', 'White cotton bralette', 'bra', 'bralette', 0, null, { tags: ['cute'], coverage: 'low', swatch: ['#ffffff', '#ffe3f1'], front: side('cotton jersey', 'white', { details: ['soft triangle cups', 'lettuce-edge trim'] }) }),
  g('sneakers_white', 'Chunky white sneakers', 'feet', 'platform sneakers', 0, null, { tags: ['casual', 'campus'], swatch: ['#ffffff', '#ffd1e8'], front: side('leather', 'white', { secondary_color: 'pink', details: ['pink laces', 'thick platform sole'] }) }),
  g('loafers', 'Penny loafers', 'feet', 'loafers', 0, null, { tags: ['campus', 'preppy'], swatch: ['#5a3a2a', '#8a5a3a'], front: side('polished leather', 'chocolate brown', { sheen: 'glossy' }) }),
  g('maryjanes_black', 'Black mary janes', 'feet', 'mary janes', 0, null, { tags: ['cute', 'cosplay'], swatch: ['#16161a', '#3a3a44'], front: side('patent leather', 'black', { sheen: 'high-gloss', details: ['buckle strap', 'chunky heel'] }) }),
  g('heels_black', 'Black stiletto pumps', 'feet', 'stiletto pumps', 0, null, { tags: ['night', 'sexy'], swatch: ['#0f0f12', '#c4002f'], front: side('patent leather', 'black', { sheen: 'high-gloss', secondary_color: 'red', details: ['10 cm heel', 'red soles'] }) }),
  g('choker_velvet', 'Velvet choker', 'neck', 'choker', 1200, 'ribbon', { tags: ['night', 'cute'], fit: 'snug', coverage: 'minimal', swatch: ['#1a1a1f', '#c0a4ff'], front: side('velvet', 'black', { texture: 'plush', details: ['tiny silver heart charm'] }) }),
  g('cat_ears', 'Cat-ear headband', 'hair', 'headband', 880, 'ribbon', { tags: ['cosplay', 'cute'], coverage: 'minimal', swatch: ['#1a1a1f', '#ffb3d6'], front: side('faux fur', 'black', { secondary_color: 'pink', texture: 'fluffy', details: ['pink inner ears'] }) }),
  g('bow_pink', 'Pink satin hair bow', 'hair', 'hair bow', 0, null, { tags: ['cute', 'femboy'], coverage: 'minimal', swatch: ['#ff8cc6', '#ffd1e8'], front: side('satin', 'hot pink', { sheen: 'satin', details: ['long trailing ribbons'] }) }),
  g('hoops_silver', 'Silver hoop earrings', 'ears', 'hoop earrings', 0, null, { tags: ['casual', 'town'], coverage: 'minimal', swatch: ['#c9ccd6', '#ffffff'], front: side('sterling silver', 'silver', { sheen: 'metallic' }) }),

  // ---- Ribbon Room: the boutique ----
  g('blouse_ruffle', 'Ruffled chiffon blouse', 'top', 'blouse', 4800, 'ribbon', { tags: ['cute', 'date'], fit: 'relaxed', coverage: 'moderate', swatch: ['#fff7fb', '#ffd1e8'], front: side('chiffon', 'ivory white', { opacity: 'semi-sheer', texture: 'ruffled', details: ['ruffled jabot', 'satin neck ribbon', 'bishop sleeves'] }) }),
  g('offshoulder_lilac', 'Lilac off-shoulder top', 'top', 'off-shoulder top', 3600, 'ribbon', { tags: ['cute', 'date', 'sexy'], fit: 'fitted', coverage: 'low', swatch: ['#d9c2ff', '#f3ecff'], front: side('ribbed knit', 'lilac', { texture: 'ribbed', details: ['bare shoulders', 'elastic shirring'] }) }),
  g('tube_pink', 'Satin tube top', 'top', 'tube top', 2900, 'ribbon', { tags: ['night', 'sexy'], fit: 'skin-tight', coverage: 'minimal', swatch: ['#ff5fa8', '#ffb3d6'], front: side('elastic satin', 'barbie pink', { sheen: 'glossy satin', details: ['big bow at center front'] }) }),
  g('tee_bunny', 'Cropped bunny tee', 'top', 'baby tee', 2200, 'ribbon', { tags: ['cute', 'casual'], fit: 'snug', coverage: 'low', swatch: ['#ffffff', '#ff8cc6'], front: side('cotton jersey', 'white', { details: ['"BUNNY" glitter print', 'pink ringer trim'] }) }),
  g('cardigan_cream', 'Cream bow cardigan', 'outer', 'cardigan', 5200, 'ribbon', { tags: ['cute', 'campus', 'date'], fit: 'relaxed', coverage: 'moderate', swatch: ['#fff4e0', '#ffd1e8'], front: side('mohair knit', 'cream', { texture: 'fluffy', details: ['ribbon ties instead of buttons', 'pearl trim'] }) }),
  g('jacket_denim_crop', 'Cropped denim jacket', 'outer', 'denim jacket', 6800, 'ribbon', { tags: ['casual', 'town'], fit: 'fitted', coverage: 'moderate', swatch: ['#6f99cf', '#ffd1e8'], front: side('denim', 'mid-wash blue', { details: ['heart patches', 'cropped at the waist'] }) }),
  g('coat_fur_pink', 'Pink faux fur coat', 'outer', 'faux fur coat', 14800, 'ribbon', { tags: ['night', 'luxury'], fit: 'oversized', coverage: 'full', swatch: ['#ffb3d6', '#ffe3f1'], front: side('faux fur', 'blush pink', { texture: 'fluffy', details: ['shawl collar', 'hidden hook closure'] }) }),
  g('skirt_tennis', 'White tennis skirt', 'bottom', 'pleated micro skirt', 3400, 'ribbon', { tags: ['cute', 'sexy', 'campus'], fit: 'flowy', coverage: 'minimal', swatch: ['#ffffff', '#e8eefc'], front: side('cotton twill', 'white', { pattern: 'pleats', details: ['very short', 'flips up in the slightest breeze'] }) }),
  g('skirt_plaid', 'Red plaid mini skirt', 'bottom', 'pleated mini skirt', 3900, 'ribbon', { tags: ['cute', 'campus'], fit: 'flowy', coverage: 'low', swatch: ['#c4223a', '#2b3a67'], front: side('wool blend', 'cherry red', { secondary_color: 'navy blue', pattern: 'plaid', details: ['gold safety pin', 'chain belt loop'] }) }),
  g('skirt_tutu', 'Puffy tulle tutu skirt', 'bottom', 'tutu skirt', 4400, 'ribbon', { tags: ['cute', 'femboy', 'cosplay'], fit: 'flowy', coverage: 'low', swatch: ['#ffd1e8', '#ffffff'], front: side('tulle', 'baby pink', { opacity: 'semi-sheer', texture: 'layered', details: ['six layers of tulle', 'satin waistband'] }) }),
  g('shorts_denim', 'Denim booty shorts', 'bottom', 'booty shorts', 2800, 'ribbon', { tags: ['casual', 'sexy', 'town'], fit: 'tight', coverage: 'minimal', swatch: ['#7fa7d8', '#ffffff'], front: side('denim', 'light wash blue', { details: ['frayed hems', 'heart-shaped back pockets'] }) }),
  g('dress_sundress', 'Strawberry sundress', 'dress', 'sundress', 6200, 'ribbon', { tags: ['cute', 'date'], fit: 'flowy', coverage: 'moderate', swatch: ['#ffffff', '#ff4d6d'], front: side('cotton voile', 'white', { secondary_color: 'red', pattern: 'strawberries', details: ['sweetheart neckline', 'tie straps'] }), back: { details: ['shirred back', 'bow ties at the shoulders'] } }),
  g('dress_slip_satin', 'Champagne satin slip dress', 'dress', 'slip dress', 8900, 'ribbon', { tags: ['night', 'date', 'sexy'], fit: 'body-hugging', coverage: 'low', swatch: ['#f2d9b8', '#fff4e0'], front: side('silk charmeuse', 'champagne', { sheen: 'glossy satin', details: ['cowl neckline', 'lace trim at the hem'] }), back: { details: ['open back to the waist', 'cross straps'] } }),
  g('dress_babydoll_pink', 'Pink babydoll dress', 'dress', 'babydoll dress', 5600, 'ribbon', { tags: ['cute', 'femboy', 'date'], fit: 'flowy', coverage: 'low', swatch: ['#ff8cc6', '#fff0f7'], front: side('chiffon', 'bubblegum pink', { texture: 'ruffled', details: ['empire waist bow', 'ruffled hem'] }) }),
  g('dress_latex', 'Black latex mini dress', 'dress', 'latex dress', 16800, 'ribbon', { tags: ['night', 'sexy', 'luxury'], fit: 'skin-tight', coverage: 'low', swatch: ['#050507', '#5a5a66'], front: side('latex', 'jet black', { sheen: 'wet-look', texture: 'slick', details: ['plunging neckline', 'front zip'] }) }),
  g('boots_thigh_white', 'White patent thigh-high boots', 'feet', 'thigh-high boots', 15800, 'ribbon', { tags: ['night', 'sexy'], swatch: ['#ffffff', '#e8e8f0'], front: side('patent leather', 'white', { sheen: 'high-gloss', details: ['12 cm block heel', 'side zip'] }) }),
  g('heels_clear', 'Clear platform heels', 'feet', 'platform heels', 7800, 'ribbon', { tags: ['night', 'sexy'], swatch: ['#e9f5ff', '#ff8cc6'], front: side('clear vinyl', 'clear', { sheen: 'high-gloss', opacity: 'sheer', details: ['15 cm stiletto', 'pink-tinted platform'] }) }),
  g('maryjanes_pink', 'Pink platform mary janes', 'feet', 'mary janes', 6400, 'ribbon', { tags: ['cute', 'femboy'], swatch: ['#ff8cc6', '#ffffff'], front: side('patent leather', 'baby pink', { sheen: 'high-gloss', details: ['heart buckle', 'chunky platform'] }) }),
  g('necklace_pearl', 'Pearl strand necklace', 'neck', 'necklace', 3800, 'ribbon', { tags: ['date', 'luxury'], coverage: 'minimal', swatch: ['#fffaf2', '#e8dccb'], front: side('freshwater pearls', 'pearl', { sheen: 'pearlescent' }) }),
  g('collar_bell', 'Pink collar with bell', 'neck', 'collar', 1800, 'ribbon', { tags: ['cosplay', 'sexy'], fit: 'snug', coverage: 'minimal', swatch: ['#ff5fa8', '#ffd84d'], front: side('faux leather', 'hot pink', { details: ['little gold bell', 'heart O-ring'] }) }),
  g('earrings_heart', 'Heart dangle earrings', 'ears', 'earrings', 1600, 'ribbon', { tags: ['cute', 'date'], coverage: 'minimal', swatch: ['#ff8cc6', '#ffd84d'], front: side('enamel', 'hot pink', { secondary_color: 'gold', sheen: 'glossy' }) }),
  g('bunny_ears', 'Fluffy bunny ears headband', 'hair', 'headband', 1400, 'ribbon', { tags: ['cosplay', 'cute'], coverage: 'minimal', swatch: ['#ffffff', '#ffd1e8'], front: side('faux fur', 'white', { secondary_color: 'pink', texture: 'fluffy', details: ['one floppy ear'] }) }),
  g('gloves_opera', 'Satin opera gloves', 'hands', 'opera gloves', 2600, 'ribbon', { tags: ['night', 'luxury'], fit: 'skin-tight', coverage: 'extended', swatch: ['#111114', '#3b3b44'], front: side('satin', 'black', { sheen: 'satin', details: ['above the elbow'] }) }),

  // ---- Lace Secret: lingerie ----
  g('bra_lace_black', 'Black lace balconette bra', 'bra', 'balconette bra', 4200, 'lace', { tags: ['sexy', 'night'], coverage: 'low', swatch: ['#111114', '#ff5fa8'], front: side('floral lace', 'black', { secondary_color: 'hot pink', opacity: 'sheer', texture: 'delicate', details: ['tiny satin bows at the cup peaks', 'contrast picot trim'] }), back: { details: ['hook-and-eye closure'] } }),
  g('panties_lace_black', 'Black lace panties', 'panties', 'cheeky panties', 2400, 'lace', { tags: ['sexy', 'night'], coverage: 'minimal', swatch: ['#111114', '#ff5fa8'], front: side('floral lace', 'black', { secondary_color: 'hot pink', opacity: 'sheer', details: ['ribbon rosette'] }), back: { details: ['cheeky cut', 'small bow at center back'] } }),
  g('bralette_pink', 'Pink triangle bralette', 'bra', 'triangle bralette', 2600, 'lace', { tags: ['cute', 'sexy'], coverage: 'minimal', swatch: ['#ffb3d6', '#ffffff'], front: side('eyelash lace', 'blush pink', { opacity: 'semi-sheer', details: ['scalloped lace edge', 'strappy back'] }) }),
  g('thong_pink', 'Pink satin thong', 'panties', 'thong', 1900, 'lace', { tags: ['sexy'], coverage: 'minimal', swatch: ['#ff8cc6', '#ffd1e8'], front: side('satin', 'hot pink', { sheen: 'glossy satin', details: ['rhinestone heart charm'] }), back: { details: ['string back'] } }),
  g('panties_frilly', 'Frilly white bloomers', 'panties', 'ruffled panties', 2200, 'lace', { tags: ['cute', 'cosplay'], coverage: 'moderate', swatch: ['#ffffff', '#ffd1e8'], front: side('cotton voile', 'white', { texture: 'ruffled', details: ['rows of lace ruffles', 'pink ribbon at the waist'] }), back: { details: ['extra ruffles across the bum'] } }),
  g('garter_belt_black', 'Black lace garter belt', 'legwear', 'garter belt and stockings', 5400, 'lace', { tags: ['sexy', 'night'], coverage: 'moderate', swatch: ['#0f0f12', '#5a5a66'], front: side('sheer lace', 'black', { opacity: 'sheer', details: ['six garter straps with bows', 'back-seam stockings included'] }), back: { details: ['back seams up the legs'] } }),
  g('fishnets', 'Fishnet thigh-highs', 'legwear', 'fishnet stockings', 1600, 'lace', { tags: ['night', 'sexy'], fit: 'skin-tight', coverage: 'extended', swatch: ['#16161a', '#ff5fa8'], front: side('fishnet', 'black', { opacity: 'sheer', details: ['lace top band'] }) }),
  g('babydoll_sheer', 'Sheer lilac babydoll', 'dress', 'babydoll', 6800, 'lace', { tags: ['sexy', 'bedroom'], fit: 'flowy', coverage: 'minimal', swatch: ['#d9c2ff', '#ffffff'], front: side('sheer mesh', 'lavender', { opacity: 'ultra-sheer', details: ['satin bow under the bust', 'marabou trim'] }) }),
  g('teddy_red', 'Red satin teddy', 'dress', 'teddy', 7600, 'lace', { tags: ['sexy', 'bedroom'], fit: 'body-hugging', coverage: 'minimal', swatch: ['#c4002f', '#ff4d6d'], front: side('satin with lace', 'crimson red', { sheen: 'glossy satin', details: ['plunging lace cups', 'high-cut legs'] }), back: { details: ['open back', 'thong back'] } }),
  g('robe_kimono', 'Satin kimono robe', 'outer', 'kimono robe', 5800, 'lace', { tags: ['bedroom', 'luxury'], fit: 'loose', coverage: 'full', swatch: ['#ffb3d6', '#fff4e0'], front: side('satin', 'blush pink', { sheen: 'satin', pattern: 'cranes', details: ['wide sleeves', 'sash belt'] }) }),
  g('harness_heart', 'Heart body harness', 'neck', 'body harness', 3200, 'lace', { tags: ['sexy', 'night'], coverage: 'minimal', swatch: ['#111114', '#ffd84d'], front: side('faux leather', 'black', { secondary_color: 'gold', details: ['heart O-ring at the sternum', 'straps over the shoulders'] }) }),

  // ---- Hoshi Mart: the hosiery rack ----
  g('socks_ankle_frill', 'Frilly ankle socks', 'legwear', 'ankle socks', 450, 'hoshi', { tags: ['cute'], coverage: 'low', swatch: ['#ffffff', '#ffd1e8'], front: side('cotton', 'white', { details: ['lace frill at the cuff'] }) }),
  g('tights_pink', 'Opaque pink tights', 'legwear', 'tights', 780, 'hoshi', { tags: ['cute', 'campus'], coverage: 'full', swatch: ['#ffb3d6', '#ffd1e8'], front: side('microfibre', 'baby pink', {}) }),
];

export let BY_ID = Object.fromEntries(CATALOG.map(x => [x.id, x]));

// A fresh closet: everything he already owns, and the looks they make.
export let STARTER = CATALOG.filter(x => !x.store || ['thighhigh_stripe', 'tights_sheer_black', 'choker_velvet', 'cat_ears', 'stockings_white'].includes(x.id)).map(x => x.id);
export let STARTER_LOOKS = [
  { id: 'hoodie', name: 'Oversized pink hoodie', slots: { panties: 'briefs_cotton_pink', legwear: 'thighhigh_stripe', top: 'tee_white', bottom: 'shorts_pleated', outer: 'hoodie_pink', feet: 'sneakers_white' } },
  { id: 'schoolboy', name: 'Sweater vest and shorts', slots: { panties: 'briefs_cotton_white', legwear: 'socks_knee_navy', top: 'shirt_white', bottom: 'shorts_pleated', outer: 'vest_navy', feet: 'loafers' } },
  { id: 'skirt', name: 'Pleated skirt and striped socks', slots: { bra: 'bralette_white', panties: 'briefs_cotton_pink', legwear: 'thighhigh_stripe', top: 'sweater_crop', bottom: 'skirt_pleated_pink', feet: 'maryjanes_black', hair: 'bow_pink' } },
  { id: 'dress', name: 'Little black dress', slots: { panties: 'briefs_cotton_white', legwear: 'tights_sheer_black', dress: 'lbd', feet: 'heels_black', neck: 'choker_velvet' } },
  { id: 'maid', name: 'Maid dress', slots: { panties: 'briefs_cotton_white', legwear: 'stockings_white', dress: 'maid_dress', feet: 'maryjanes_black', hair: 'cat_ears' } },
  { id: 'jeans', name: 'Boyfriend jeans and a crop top', slots: { panties: 'briefs_cotton_white', top: 'crop_black', bottom: 'jeans_boyfriend', feet: 'sneakers_white', ears: 'hoops_silver' } },
];

let PATTERN = { stripes: 'striped', plaid: 'plaid', strawberries: 'strawberry-print', cranes: 'crane-print', pleats: '' };
let clean = xs => xs.filter(x => x && x !== 'plain' && x !== 'none' && x !== 'opaque' && x !== 'matte');

/** "a cropped baby pink angora knit sweater (puff sleeves)": one garment, as you'd see it on him. */
export function phrase(x, { details = true } = {}) {
  let f = x.front || {};
  if (x.type === 'outfit') return [x.name.toLowerCase(), details && f.details?.[0] ? `(${f.details[0]})` : ''].filter(Boolean).join(' '); // an old one-piece outfit
  let colour = [f.color, f.secondary_color && `and ${f.secondary_color}`].filter(Boolean).join(' ');
  let look = clean([f.opacity !== 'opaque' ? f.opacity : '', f.pattern && f.pattern !== 'plain' ? PATTERN[f.pattern] ?? f.pattern : '']).join(' ');
  let base = `${colour} ${look ? look + ' ' : ''}${f.fabric} ${x.type}`.replace(/\s+/g, ' ').trim();
  let extra = details ? [...(f.details || []), ...((x.back?.details || []).slice(0, 1))].slice(0, 2) : [];
  return extra.length ? `${base} (${extra.join(', ')})` : base;
}

/** The whole outfit, outer layer first, as a sentence the meta-NPC and the image generator can use. */
// Appended to picture prompts so the generator doesn't invent extra layers (a jacket, leggings, a necklace).
export let ONLY_THESE = 'He wears only the garments listed here and nothing else: no extra clothing, layers, accessories or jewellery that are not described.';

export function describe(worn, { underwear = true } = {}) {
  let order = ['outer', 'dress', 'top', 'bottom', 'legwear', 'feet', 'neck', 'ears', 'hair', 'hands', 'bra', 'panties'];
  let parts = order.map(k => worn[k]).filter(Boolean);
  let shown = parts.filter(x => underwear || !['bra', 'panties'].includes(x.slot));
  if (!shown.length) return 'nothing at all';
  return shown.map(x => phrase(x)).join(', ');
}

/** How much he's showing, 0 (bundled up) to 100 (barely there), and the vibe the clothes add up to. */
export function rating(worn) {
  let cover = { full: 0, extended: 1, moderate: 2, low: 3, minimal: 4, micro: 5 };
  let body = ['dress', 'top', 'bottom', 'outer'].map(k => worn[k]).filter(Boolean);
  // the most revealing body layer sets the tone; no outer layer and no top underneath add a little
  let worst = body.reduce((m, x) => Math.max(m, cover[x.coverage] ?? 2), 0);
  let exposure = !body.length ? 100 : Math.round(Math.min(100, (worst / 5) * 70 + (worn.outer ? 0 : 15) + (worn.bra || worn.dress || worn.top ? 0 : 15)));
  if (worn.outer?.coverage === 'full') exposure = Math.min(exposure, 25);
  let tags = {};
  for (let x of Object.values(worn)) for (let t of x?.tags || []) tags[t] = (tags[t] || 0) + 1;
  let top = Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);
  return { exposure, tags: top };
}
