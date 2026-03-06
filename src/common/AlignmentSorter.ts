/**
 * This class conatins methods for sorting sequences
 */
import { IListOfPropObjects, IPropObjectInstanceInList } from "./GlobalEnumObject";
import { Alignment, ISequence } from "./Alignment";
import { BLOSUM62 } from "./BLOSUM";


export interface SequenceSorterInstance extends IPropObjectInstanceInList {
  sortFn: (
    sequencesAsInput: ISequence[],
    alignment: Alignment
  ) => ISequence[];
}

export const SequenceSorter = (() => {
  //
  //
  // HELPER
  //
  //
  /**
   * Compute the Hamming distance between two aligned sequences.
   * Positions beyond the shorter sequence are treated as differences,
   * contributing `|len1 - len2|` mismatches.
   *
   * @param seq1 First sequence.
   * @param seq2 Second sequence.
   * @returns The number of positions at which the two sequences differ.
   */
  function hammingDistance(seq1: ISequence, seq2: ISequence) {
    const minLength =
      seq1.sequence.length < seq2.sequence.length
        ? seq1.sequence.length
        : seq2.sequence.length;
    //if they are not the same length, those extra positions in one
    //sequence count as differences to the other sequence
    let distance = Math.abs(seq1.sequence.length - seq2.sequence.length);
    for (var i = 0; i < minLength; i++) {
      if (seq1.sequence[i] !== seq2.sequence[i]) {
        distance += 1;
      }
    }
    return distance;
  }

  /**
   * Compute the cumulative BLOSUM62 alignment score between two sequences.
   * Positions where either sequence has a character not present in the BLOSUM62
   * matrix (e.g., lower-case letters or gaps) contribute a score of 0.
   *
   * @param seq1 First sequence.
   * @param seq2 Second sequence.
   * @returns The BLOSUM62 score summed over all matched positions.
   */
  function blosumScore(seq1: ISequence, seq2: ISequence) {
    const minLength =
      seq1.sequence.length < seq2.sequence.length
        ? seq1.sequence.length
        : seq2.sequence.length;
    let score = 0;
    for (var i = 0; i < minLength; i++) {
      if (
        BLOSUM62.has(seq1.sequence[i]) &&
        BLOSUM62.get(seq1.sequence[i])!.has(seq2.sequence[i])
      ) {
        score += BLOSUM62.get(seq1.sequence[i])!.get(seq2.sequence[i])!;
      } else {
        //one or both letters are not in the blosum alignment. Occurs when
        //there are lower case letters or gaps.
        //TODO: is counting as zero the correct way to handle this?
      }
    }
    return score;
  }


  //
  //
  // AVAILBLE SORT TYPES WITH FUNCTIONS
  //
  //
  const propList = {

    /** Return sequences in the original input order (no sorting). */
    INPUT: {
      key: "as-input",
      description: "As input",
      sortFn: (sequencesAsInput, alignment) => sequencesAsInput
    } satisfies SequenceSorterInstance,

    /** Sort by Hamming distance to the query sequence (closest first). */
    HAMMING_DIST_QUERY: {
      key: "hamming-dist-to-query",
      description: "Hamming distance to query sequence",
      sortFn: (sequences, alignment) => {
        const querySeq = alignment.getQuery();
        return sequences
          .map((s) => s) //copy list
          .sort((seq1, seq2) => {
            const dist1 = hammingDistance(querySeq, seq1);
            const dist2 = hammingDistance(querySeq, seq2);
            return dist1 - dist2;
          });
      }
    } satisfies SequenceSorterInstance,

    /** Sort by Hamming distance to the consensus sequence (closest first). */
    HAMMING_DIST_CONSENSUS: {
      key: "hamming-dist-to-consensus",
      description: "Hamming distance to consensus sequence",
      sortFn: (sequences, alignment) => {
        const consensusSeq = alignment.getConsensus();
        return sequences
          .map((s) => s)
          .sort((seq1, seq2) => {
            const dist1 = hammingDistance(consensusSeq, seq1);
            const dist2 = hammingDistance(consensusSeq, seq2);
            return dist1 - dist2;
          });
      }
    } satisfies SequenceSorterInstance,

    /** Sort by BLOSUM62 score relative to the query sequence (highest score first). */
    BLOSUM62_SCORE_QUERY: {
      key: "blosum-score-to-query",
      description: "BLOSUM62 score to query sequence",
      sortFn: (sequences, alignment) => {
        const querySeq = alignment.getQuery();
        return sequences
          .map((s) => s)
          .sort((seq1, seq2) => {
            const dist1 = blosumScore(querySeq, seq1);
            const dist2 = blosumScore(querySeq, seq2);
            return dist2 - dist1; //reverse from distance
          });
      }
    } satisfies SequenceSorterInstance,

    /** Sort by BLOSUM62 score relative to the consensus sequence (highest score first). */
    BLOSUM62_SCORE_CONSENSUS: {
      key: "blosum-score-to-consensus",
      description: "BLOSUM62 score to consensus sequence",
      sortFn: (sequences, alignment) => {
        const consensusSeq = alignment.getConsensus();
        return sequences
          .map((s) => s)
          .sort((seq1, seq2) => {
            const dist1 = blosumScore(consensusSeq, seq1);
            const dist2 = blosumScore(consensusSeq, seq2);
            return dist2 - dist1; //reverse from distance
          });
      }
    } satisfies SequenceSorterInstance,
  };

  // 
  // 
  // LIST OF ALL AVAILABLE OPTIONS
  // 
  // 
  return {
    ...propList,
    ...IListOfPropObjects<SequenceSorterInstance>(Object.values(propList))
  };
})();
