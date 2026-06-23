# MSA Editor 1.0

MSA Editor 1.0 is a powerful web-based tool for editing, fragmenting, and analyzing multiple sequence alignments (MSAs). Built as a fork of [Alignment Viewer 2.0](https://github.com/sanderlab/AlignmentViewer2.0), MSA Editor extends the viewer's capabilities with comprehensive editing and export functionality.

## Key Features

MSA Editor provides:

- **Interactive MSA Visualization**: Display alignment details down to individual residues, with support for viewing the entire alignment
- **Sequence Editing**: Perform complex edits including:
  - Multiple-layer cut rows (Layer A and Layer B) for fragment definition
  - Fragment naming and management
  - Row exclusion and filtering
  - X-residue (unknown amino acid/nucleotide) replacement and autofill
- **Fragment Export**: Export individual fragments as separate FASTA files with automated cleavage-site analysis
- **Session Management**: Save and restore editing sessions with full undo/redo support
- **Multiple Alignment Formats**: Support for FASTA and Stockholm formats
- **Protein Support**: Full support for protein sequences only
- **Advanced Visualization**: 
  - Sequence logos with customizable styling
  - Consensus sequence display
  - Conservation and gap statistics
  - Multiple color schemes and styling options
  - Alignment sorting capabilities
- **Performance Optimized**: Client-side only, virtualized rendering for handling large alignments
- **Export Options**: 
  - Save edited alignments in multiple formats
  - Export fragments with cleavage-site tables (TSV)
  - Support for both direct folder writes and ZIP archives

## Getting Started

The MSA Editor is live at http://139.165.240.30/msaeditor/ hosted by ULiège.

### Installation

Clone the repository and install dependencies:

```sh
git clone https://github.com/NikolaySimankov/MSAeditor.git
cd MSAeditor
yarn
```

### Running the Development Server

```sh
yarn start
```

The application will start at `http://localhost:3000`

### Building for Production

```sh
yarn build
cd build
python3 -m http.server
```

### Running Tests

```sh
yarn test
```

## Using MSA Editor

### Workflow Overview

1. **Load an Alignment**: Use the file loader to open a FASTA or Stockholm format alignment
2. **Define Fragments**: Click on the cut rows to mark cleavage sites and create fragments
3. **Name Fragments**: Rename fragments as needed (Fragment names can be customized)
4. **Exclude Rows**: Remove unwanted sequences from your alignemnt
5. **Replace X-Residues**: Use the X-residue overlay to replace previously missing residues by comparinson to highly similar sequences
6. **Export Results**: 
   - Export individual fragments as FASTA or ALN_FASTA files
   - Generate cleavage-site analysis tables
   - Save editing sessions for later restoration

### Keyboard Shortcuts

- **Ctrl+Z / Ctrl+Y**: Undo/Redo edits
- **Ctrl+F**: Open sequence search

### Session Persistence

MSA Editor allows you to save your work as `.msawork` files. These sessions store:
- Cut positions (both Layer A and Layer B)
- Fragment names
- Row exclusions
- X-residue replacements
- View state (active layer, zoom level, etc.)

ZIP archives exported with fragments include both the edited alignment and the session file for easy restoration.

## Architecture

### Performance Strategy

MSA Editor inherits the high-performance design from Alignment Viewer 2.0:

1. **Virtual Scrolling**: Only visible portions of large MSAs are rendered in the DOM, preventing performance degradation with large alignments

3. **Web Workers**: Background processing for alignment analysis operations

### Key Components

- **AlignmentViewer**: Core MSA display and interaction component
- **SequenceSidebar**: Sequence information and motif search interface
- **FragmentCutRow**: UI for defining and managing fragment boundaries
- **SequenceLogo**: Consensus and conservation visualization
- **PositionalBarplot**: Position-wise statistics visualization
- **EditReducer**: Undo/redo history management for all edits

## Credits

MSA Editor 1.0 is built upon the excellent work of the Alignment Viewer 2.0 team:

**Alignment Viewer 2.0** was developed at the Dana-Farber Cancer Institute and Harvard Medical School by:
- Yang Su
- Andrew Diamantoukos
- Chris Sander
- Nicholas Gauthier

MSA Editor extends this foundation with editing and export capabilities.

## Color Schemes

MSA Editor inherits color scheme definitions from the [msa-colorschemes](https://github.com/wilzbach/msa-colorschemes) repository, part of the [MSAViewer project](https://github.com/wilzbach/msa), which derived many schemes from [JalView](https://www.jalview.org/help/html/colourSchemes/).


## License

MSA Editor 1.0 is licensed under the MIT license. As a derivative work, it maintains compatibility with the original Alignment Viewer 2.0 MIT license.