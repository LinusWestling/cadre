/**
 * Short, distinct, easy-to-say words for the pairing check (ob-pair step 3, ph-confirm).
 * 256 words → 3 words = 24 bits, shown on both screens and compared by a person.
 */
export const WORDS: readonly string[] = (
  'acorn amber anchor apple arrow aspen atlas autumn badge bamboo banjo barley basil beacon berry birch ' +
  'bison blossom bonnet border breeze brick bridge brook bubble buckle bugle cabin cactus camel candle canoe ' +
  'canyon carbon cargo carpet castle cedar cello chalk cherry cider cinder citrus clover cobalt cocoa comet ' +
  'copper coral cotton cougar crane crater cricket crystal cypress daisy dawn delta denim desert dingo dolphin ' +
  'dragon drift dune eagle ember engine falcon fennel fern ferry fiddle figure flint forest fossil fox frost ' +
  'galaxy garden garnet gecko ginger glacier globe gopher granite gravel grove guitar gull harbor harvest ' +
  'hazel heron hickory hollow honey hornet husky iceberg indigo iris island ivory jade jaguar jasmine jelly ' +
  'jet juniper kayak kernel kettle kiwi koala lagoon lantern larch lark lava lemon lilac lily linen lizard ' +
  'llama lobster locket lotus lumber lynx magnet mango maple marble meadow melon meteor mint mirror mocha ' +
  'monsoon moose mosaic moss nectar nickel nova nutmeg oak oasis ocean olive onyx opal orbit orchid osprey ' +
  'otter oyster paddle panda papaya parrot pebble pepper petal pigeon pine planet plum pollen poppy prairie ' +
  'puffin pumpkin quartz quill quince rabbit radar raven reef ribbon river robin rocket rose ruby saddle ' +
  'saffron salmon sapphire satin seven shell sierra silver sparrow spruce squid stone summit swan tango ' +
  'thistle thunder tiger timber topaz tulip tundra turtle umber valley velvet violet walnut walrus willow ' +
  'winter wren yarrow yonder zebra zenith zinc canary hamlet jungle kestrel lumen marlin nimbus pecan ' +
  'quokka sequoia tamarind tropic vapor wombat almond badger cobra dove elm fig grape hawk ink jasper kelp'
).split(' ');

/** Each byte is already a uniform index into the 256-word list. */
export function wordsFor(bytes: Uint8Array, n = 3): string[] {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(WORDS[bytes[i] ?? 0] as string);
  return out;
}
