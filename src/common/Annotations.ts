/**
 * Well-known internal annotation field keys. These are prefixed with `@@`
 * to avoid collisions with user-defined annotation keys from FASTA headers
 * or Stockholm markup.
 */
export enum DEFAULT_ANNOTATION_FIELDS {
  ID = "@@id",
  ACTUAL_ID = "@@actualId",
  DESCRIPTION = "@@description",
  BEGIN = "@@begin",
  END = "@@end",
  LINK = "@@link",
  REAL_LENGTH = "@@realLength",
  ALIGNED_LENGTH = "@@alignedLength",
  LEFT_GAP_COUNT = "@@leftGapCount",
  INTERNAL_GAP_COUNT = "@@internalGapCount",
  RIGHT_GAP_COUNT = "@@rightGapCount",
};

/**
 * The canonical annotation object attached to every `ISequence`.
 * Always contains `ID` and `ACTUAL_ID`; all other fields are optional.
 * Extra key/value pairs from FASTA headers or Stockholm GS lines are
 * stored as `string | number | undefined` under their original field names.
 */
export type TAnnotations = {
  [DEFAULT_ANNOTATION_FIELDS.ID]: string,
  [DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID]: string,
  [DEFAULT_ANNOTATION_FIELDS.DESCRIPTION]?: string,
  [DEFAULT_ANNOTATION_FIELDS.BEGIN]?: number,
  [DEFAULT_ANNOTATION_FIELDS.END]?: number,
  [DEFAULT_ANNOTATION_FIELDS.LINK]?: string,
  [key: string]: string | number | undefined,
}

type TAnnotationParser = {
  pattern: RegExp,
  name: string,
  toUrl: (actualId: string, matches: RegExpMatchArray) => string,
  parseAnnotations: (actualId: string, desc: string) => Partial<TAnnotations>,
}

const SEQUENCE_ANNOTATION_PARSERS: TAnnotationParser[] = [{
  name: "UniProt",
  pattern: /^sp\|([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})\|([A-Z0-9]{1,5}_[A-Z0-9]{1,5})$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniprotkb?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsFromUniProtDescription,
}, {
  name: "UniProt",
  pattern: /^tr\|([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})\|\1_[A-Z0-9]{1,5}$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniprotkb?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsFromUniProtDescription,
}, {
  name: "UniProt",
  pattern: /^([OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2})(?:\.(\d+))?$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniprotkb?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsFromUniProtDescription,
}, {
  name: "UniRef",
  pattern: /^(UniRef(?:100|90|50)_(?:[OPQ][0-9][A-Z0-9]{3}[0-9]|[A-NR-Z][0-9](?:[A-Z][A-Z0-9]{2}[0-9]){1,2}|UPI[A-Z0-9]+))(?:\.(\d+))?$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniref?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsFromUniProtDescription,
}, {
  name: "UniProt",
  pattern: /^([A-Z0-9]{1,5}_[A-Z0-9]{1,5})(?:\.(\d+))?$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniprotkb?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsFromUniProtDescription,
}, {
  name: "UniParc",
  pattern: /^(UPI[A-Z0-9]+)(?:\.(\d+))?$/,
  toUrl: (actualId, m) => `https://www.uniprot.org/uniparc?query=${m[1]}`,
  parseAnnotations: parseAnnotationFieldsDefault,
}, {
  name: "MGnify",
  pattern: /^(MGYS\d+)(?:\.(\d+))?$/,
  toUrl: (actualId, m) => `https://www.ebi.ac.uk/metagenomics/studies/${m[1]}`,
  parseAnnotations: parseAnnotationFieldsDefault,
}];

/**
 * Format an annotation field name for human-readable display.
 * Strips leading `@` characters, capitalizes the first letter, and inserts
 * spaces before camelCase word boundaries.
 *
 * @param fieldName A raw annotation key such as `"@@realLength"` or `"GN"`.
 * @returns A human-readable label such as `"Real Length"`.
 */
export function formatFieldName(fieldName: string): string {
  let formattedFieldName: string = fieldName.replace(/@/g, "").trim()
  formattedFieldName = formattedFieldName.charAt(0).toUpperCase() + formattedFieldName.slice(1)
  formattedFieldName = formattedFieldName.replace(/([a-z])([A-Z])/g, '$1 $2');
  formattedFieldName = formattedFieldName.replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
  return formattedFieldName
}

/**
 * Fallback annotation parser: stores the description string as-is under
 * the `DESCRIPTION` field. Used when no specialized parser matches the sequence ID.
 *
 * @param actualId The canonical sequence identifier (unused by this parser).
 * @param desc     The raw description text following the identifier.
 * @returns Partial annotation object containing only `DESCRIPTION` (if non-empty).
 */
function parseAnnotationFieldsDefault(actualId: string, desc: string): Partial<TAnnotations> {
  const annotations: Partial<TAnnotations> = {};
  if (desc) {
    annotations[DEFAULT_ANNOTATION_FIELDS.DESCRIPTION] = desc;
  }

  return annotations;
}

/**
 * Parse annotation fields from a UniProt-style description string.
 * Extracts `key=value` pairs (e.g., `OS=Homo sapiens GN=TP53 PE=1 SV=2`) and
 * stores everything before the first pair as the `DESCRIPTION` field.
 *
 * @param actualId The canonical sequence identifier (unused by this parser).
 * @param desc     The raw description text.
 * @returns Partial annotation object with individual field values separated out.
 */
function parseAnnotationFieldsUniProtStyle(actualId: string, desc: string): Partial<TAnnotations> {
  const annotations: Partial<TAnnotations> = {};

  const matches = Array.from(desc.matchAll(/(\S+)=(.+?)(?=\s+\S+=|$)/g));
  let description = desc;
  if (matches.length > 0) {
    description = desc.substring(0, matches[0].index);
  }

  if (description) {
    annotations[DEFAULT_ANNOTATION_FIELDS.DESCRIPTION] = description;
  }

  for (const m of matches) {
    annotations[m[1]] = m[2];
  }

  return annotations;
}

const UNIPROT_FIELD_NAMES: Record<string, string> = {
  "OS": "Organism",
  "OX": "Organism ID",
  "GN": "Gene",
  "PE": "Evidence",
  "SV": "Ver",
  "n": "Members",
  "Tax": "Taxon",
  "TaxID": "Taxon ID",
  "RepID": "Representative",
  "status": "Status",
};

const UNIPROT_PROTEIN_EXISTENCE: Record<string, string> = {
  1: "Protein",
  2: "Transcript",
  3: "Homology",
  4: "Predicted",
  5: "Uncertain",
};

/**
 * Specialised UniProt/UniRef description parser.
 * Calls `parseAnnotationFieldsUniProtStyle` and then:
 *  - Decodes `PE` values to their human-readable protein-existence category.
 *  - Renames known two-letter UniProt field codes (e.g. `OS`, `GN`) to long-form names.
 *
 * @param actualId The canonical sequence identifier (unused by this parser).
 * @param desc     The raw UniProt description string.
 * @returns Fully annotated partial object with renamed and decoded fields.
 */
function parseAnnotationFieldsFromUniProtDescription(actualId: string, desc: string): Partial<TAnnotations> {
  const annotations = parseAnnotationFieldsUniProtStyle(actualId, desc);
  for (const field of Object.keys(annotations)) {
    if ((field === "PE") && (annotations["PE"] !== undefined) && (annotations["PE"] in UNIPROT_PROTEIN_EXISTENCE)) {
      annotations["PE"] = UNIPROT_PROTEIN_EXISTENCE[annotations["PE"]];
    }

    if (field in UNIPROT_FIELD_NAMES) {
      annotations[UNIPROT_FIELD_NAMES[field]] = annotations[field];
      delete annotations[field];
    }
  }

  return annotations;
}

/**
 * Returns `true` if the character is a standard alignment gap character
 * (`"-"` or `"."`), `false` otherwise.
 */
function isGapChar(char: string): boolean {
  return ((char === "-") || (char === "."));
}

/**
 * Measure various length statistics for a raw aligned sequence string.
 *
 * @param sequenceString An aligned sequence string that may contain gap characters.
 * @returns An object with:
 *   - `realLength`:        number of non-gap residues.
 *   - `alignedLength`:     sequence length excluding leading and trailing gaps.
 *   - `leftGapCount`:      number of leading gap characters.
 *   - `internalGapCount`:  number of gap characters between the first and last residue.
 *   - `rightGapCount`:     number of trailing gap characters.
 */
function calcSequenceLength(sequenceString: string) {
  let realLength = 0, gapCount = 0, leftGapCount = 0, internalGapCount = 0, rightGapCount = 0;
  let internal = false;
  for (let i = 0; i < sequenceString.length; ++i) {
    if (isGapChar(sequenceString[i])) {
      ++gapCount;
    } else {
      ++realLength;
      if (!internal) {
        internal = true;
        leftGapCount = gapCount;
        gapCount = 0;
      } else if (gapCount > 0) {
        internalGapCount += gapCount;
        gapCount = 0;
      }
    }
  }
  rightGapCount = gapCount;
  const alignedLength = sequenceString.length - leftGapCount - rightGapCount;
  // const realLength = alignedLength - internalGapCount

  return {
    realLength,
    alignedLength,
    leftGapCount,
    internalGapCount,
    rightGapCount,
  };
}

/**
 * Build a complete `TAnnotations` object for a single sequence.
 *
 * Handles:
 *  - Parsing Pfam/Stockholm-style `id/start-end` identifiers.
 *  - Computing gap statistics (`leftGapCount`, `internalGapCount`, etc.).
 *  - Matching the identifier against known databases (UniProt, UniRef, UniParc,
 *    MGnify) to derive a hyperlink and to parse the description.
 *  - Falling back to a generic UniProt-style key=value description parser.
 *
 * @param id       Raw sequence identifier as it appears in the alignment file.
 * @param sequence The aligned sequence string (may contain gap characters).
 * @param desc     Optional description string from the FASTA header or Stockholm GS line.
 * @returns A fully-populated `TAnnotations` object.
 */
export function parseSequenceAnnotations(id: string, sequence: string, desc?: string): TAnnotations {
  const {
    realLength,
    alignedLength,
    leftGapCount,
    internalGapCount,
    rightGapCount,
  } = calcSequenceLength(sequence);

  let actualId = id, begin = 1, end = realLength;
  const m = id.match(/^([^/]*)\/(\d+)-(\d+)$/);
  if (m) {
    actualId = m[1];
    begin = Number(m[2]);
    end = Number(m[3]);
  }

  const annotations: TAnnotations = {
    [DEFAULT_ANNOTATION_FIELDS.ID]: id,
    [DEFAULT_ANNOTATION_FIELDS.ACTUAL_ID]: actualId,
    [DEFAULT_ANNOTATION_FIELDS.BEGIN]: begin,
    [DEFAULT_ANNOTATION_FIELDS.END]: end,
    [DEFAULT_ANNOTATION_FIELDS.LINK]: undefined,
    [DEFAULT_ANNOTATION_FIELDS.REAL_LENGTH]: realLength,
    [DEFAULT_ANNOTATION_FIELDS.ALIGNED_LENGTH]: alignedLength,
    [DEFAULT_ANNOTATION_FIELDS.LEFT_GAP_COUNT]: leftGapCount,
    [DEFAULT_ANNOTATION_FIELDS.INTERNAL_GAP_COUNT]: internalGapCount,
    [DEFAULT_ANNOTATION_FIELDS.RIGHT_GAP_COUNT]: rightGapCount,
  };

  let parserMatched = false;
  for (const parser of SEQUENCE_ANNOTATION_PARSERS) {
    const m = actualId.match(parser.pattern);
    if (!m) {
      continue;
    }

    parserMatched = true;
    annotations[DEFAULT_ANNOTATION_FIELDS.LINK] = parser.toUrl(actualId, m);

    if (desc) {
      const _annotations = parser.parseAnnotations(actualId, desc);
      Object.assign(annotations, _annotations);
    }
  }

  if (!parserMatched && desc) {
    const _annotations = parseAnnotationFieldsUniProtStyle(actualId, desc);
    Object.assign(annotations, _annotations);
  }

  return annotations;
}

