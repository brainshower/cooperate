<!-- Source: pptx-ts 5.0.0, docs/getting-started/first-deck.md (https://github.com/shbernal/pptx-ts), MIT License. Links point into that repository. -->

# Your first deck

> **In `pptx_run`.** The examples are written as a `pptx_run` script: `deck` is the deck being edited, already loaded; pictures and other workspace files come from `readImage(path)`; and the deck is saved for you when the script ends. A script can't import modules, read or write files itself, or fetch URLs. Where an example imports another name from pptx-ts (an enum such as `TableStyle`, or a helper such as `isPicture`), that name isn't available in a script: write the value it stands for, or test `shape.shapeType` instead.

This page builds a four-slide quarterly summary from an array of numbers: a title slide, a slide of
bullet points with speaker notes, a table and a bar chart. Each section adds a few lines, and the
[complete program](#the-complete-program) is at the end.

You need Node.js 24 or later and the package installed ([Installation](installation.md)). Save the
program as `deck.mts` and run it with `node deck.mts`. Node 24 runs TypeScript directly by stripping
the types, so there is no build step.

## The data

In a real report this array comes from a database or an API:

```ts
const quarters = [
  { quarter: "Q1", revenue: 1.2, customers: 310 },
  { quarter: "Q2", revenue: 1.5, customers: 355 },
  { quarter: "Q3", revenue: 1.9, customers: 420 },
  { quarter: "Q4", revenue: 2.3, customers: 480 },
]
```

## Create the presentation

```ts
const pptx = new PptxTs() // PptxTs is passed to the script
pptx.layout = "LAYOUT_WIDE"
```

`PptxTs` is the presentation. `layout` sets the slide size for the whole deck: `LAYOUT_WIDE` is
13.333 by 7.5 inches, the widescreen size PowerPoint uses for a new deck. Without it you get
`LAYOUT_16x9`, 10 by 5.625 inches.

## A title slide

```ts
const cover = pptx.addSlide()
cover.background = { color: "1F3A5F" }
cover.addText("Quarterly summary", {
  x: 0.8, y: 2.6, w: 11.7, h: 1.2,
  fontSize: 44, bold: true, color: "FFFFFF",
})
cover.addText("Revenue and customers, Q1 to Q4", {
  x: 0.8, y: 3.8, w: 11.7, h: 0.8,
  fontSize: 20, color: "C9D6E8",
})
```

`addSlide()` appends a slide and returns it. Every `add*` call on a slide takes the content first,
then one options object holding the position, the size and the formatting together.

- `x` and `y` place the top-left corner of the text box, and `w` and `h` size it. All four are in
  inches from the top-left corner of the slide.
- Colours are six-digit hex values. A leading `#` is accepted too.

In PowerPoint this is a dark blue slide with a large white title and a paler subtitle under it.

## Bullet points and speaker notes

```ts
const total = quarters.reduce((sum, q) => sum + q.revenue, 0)
const best = quarters.reduce((a, b) => (b.revenue > a.revenue ? b : a))
const peakCustomers = Math.max(...quarters.map((q) => q.customers))

const highlights = pptx.addSlide()
highlights.addText("Highlights", { x: 0.8, y: 0.5, w: 11.7, h: 0.9, fontSize: 32, bold: true })
highlights.addText(
  [
    { text: `Revenue for the year: $${total.toFixed(1)}M`, options: { bullet: true, breakLine: true } },
    { text: `Best quarter: ${best.quarter}, at $${best.revenue.toFixed(1)}M`, options: { bullet: true, breakLine: true } },
    { text: `Customers at the peak: ${peakCustomers}`, options: { bullet: true } },
  ],
  { x: 0.8, y: 1.6, w: 11.7, h: 3, fontSize: 24 },
)
highlights.addNotes("Q4 includes the holiday promotion, so expect Q1 to come in lower.")
```

Instead of a string, `addText` takes an array of runs here. Each run is a piece of text with its own
options: `bullet: true` makes it a bullet point, and `breakLine: true` ends the paragraph after it.
The options object after the array applies to the whole box.

`addNotes` writes the speaker notes, which PowerPoint shows under the slide and in Presenter View.

## A table from the data

```ts
const tableSlide = pptx.addSlide()
tableSlide.addText("By quarter", { x: 0.8, y: 0.5, w: 11.7, h: 0.9, fontSize: 32, bold: true })

const header = { bold: true, color: "FFFFFF", fill: { color: "1F3A5F" } }
const rows: TableRow[] = [
  [
    { text: "Quarter", options: header },
    { text: "Revenue ($M)", options: header },
    { text: "Customers", options: header },
  ],
  ...quarters.map((q): TableRow => [
    { text: q.quarter },
    { text: q.revenue.toFixed(1), options: { align: "right" } },
    { text: String(q.customers), options: { align: "right" } },
  ]),
]
tableSlide.addTable(rows, { x: 0.8, y: 1.6, w: 8, colW: [2, 3, 3], fontSize: 18 })
```

A table is a list of rows, and a row is a list of cells. Each cell has its `text` and, optionally,
its own `options`. `colW` sets the column widths in inches. A table with more rows than fit on one
slide can continue onto new slides by itself; [Tables](../tables.md) covers that and the rest of the
styling.

## A chart from the same data

```ts
const chartSlide = pptx.addSlide()
chartSlide.addText("Revenue by quarter", { x: 0.8, y: 0.5, w: 11.7, h: 0.9, fontSize: 32, bold: true })
chartSlide.addChart(
  [
    {
      name: "Revenue ($M)",
      labels: quarters.map((q) => q.quarter),
      values: quarters.map((q) => q.revenue),
    },
  ],
  {
    type: "bar",
    x: 0.8, y: 1.6, w: 11.7, h: 5.4,
    chartColors: ["1F3A5F"],
    showValue: true,
    dataLabelFormatCode: "0.0",
  },
)
```

The first argument is a list of series, each with a `name`, the category `labels` and one number per
label in `values`. `type` picks the chart. The chart carries a workbook with those numbers inside the
file, so right-clicking it in PowerPoint and choosing **Edit Data** opens them.

## Save the file

In `pptx_run`, don't save the generator yourself (`writeFile` is refused). Append its slides to the
deck being edited, and the deck is saved when the script ends:

```ts
await deck.appendSlides(pptx, { layout: deck.layouts()[0].name })
```

Outside `pptx_run`, `writeFile` writes a file under Node and downloads in a browser. To get the bytes:

```ts
const bytes = await pptx.toBytes()
```

[Where it runs](runtime.md#which-build-the-bare-import-gives-you) lists what
`writeFile` does in each runtime.

## The complete program

<!-- first-deck:program -->
```ts
// pptx_run { path: "Quarterly summary.pptx", script } on a new deck
export default async ({ deck, PptxTs }) => {
  const quarters = [
    { quarter: "Q1", revenue: 1.2, customers: 310 },
    { quarter: "Q2", revenue: 1.5, customers: 355 },
    { quarter: "Q3", revenue: 1.9, customers: 420 },
    { quarter: "Q4", revenue: 2.3, customers: 480 },
  ]

  const pptx = new PptxTs()
  // The generator's slide size must equal the deck's: a new deck is 16:9 (10 × 5.625 in).
  pptx.layout = "LAYOUT_16x9"

  // Title slide
  const cover = pptx.addSlide()
  cover.background = { color: "1F3A5F" }
  cover.addText("Quarterly summary", {
    x: 0.6, y: 1.8, w: 8.8, h: 1.0,
    fontSize: 36, bold: true, color: "FFFFFF",
  })
  cover.addText("Revenue and customers, Q1 to Q4", {
    x: 0.6, y: 2.9, w: 8.8, h: 0.6,
    fontSize: 20, color: "C9D6E8",
  })

  // Bullet points and speaker notes
  const total = quarters.reduce((sum, q) => sum + q.revenue, 0)
  const best = quarters.reduce((a, b) => (b.revenue > a.revenue ? b : a))
  const peakCustomers = Math.max(...quarters.map((q) => q.customers))

  const highlights = pptx.addSlide()
  highlights.addText("Highlights", { x: 0.6, y: 0.4, w: 8.8, h: 0.8, fontSize: 28, bold: true })
  highlights.addText(
    [
      { text: `Revenue for the year: $${total.toFixed(1)}M`, options: { bullet: true, breakLine: true } },
      { text: `Best quarter: ${best.quarter}, at $${best.revenue.toFixed(1)}M`, options: { bullet: true, breakLine: true } },
      { text: `Customers at the peak: ${peakCustomers}`, options: { bullet: true } },
    ],
    { x: 0.6, y: 1.3, w: 8.8, h: 3, fontSize: 20 },
  )
  highlights.addNotes("Q4 includes the holiday promotion, so expect Q1 to come in lower.")

  // A table from the data
  const tableSlide = pptx.addSlide()
  tableSlide.addText("By quarter", { x: 0.6, y: 0.4, w: 8.8, h: 0.8, fontSize: 28, bold: true })

  const header = { bold: true, color: "FFFFFF", fill: { color: "1F3A5F" } }
  const rows = [
    [
      { text: "Quarter", options: header },
      { text: "Revenue ($M)", options: header },
      { text: "Customers", options: header },
    ],
    ...quarters.map((q) => [
      { text: q.quarter },
      { text: q.revenue.toFixed(1), options: { align: "right" } },
      { text: String(q.customers), options: { align: "right" } },
    ]),
  ]
  tableSlide.addTable(rows, { x: 0.6, y: 1.3, w: 7, colW: [2, 2.5, 2.5], fontSize: 16 })

  // A chart from the same data
  const chartSlide = pptx.addSlide()
  chartSlide.addText("Revenue by quarter", { x: 0.6, y: 0.4, w: 8.8, h: 0.8, fontSize: 28, bold: true })
  chartSlide.addChart(
    [
      {
        name: "Revenue ($M)",
        labels: quarters.map((q) => q.quarter),
        values: quarters.map((q) => q.revenue),
      },
    ],
    {
      type: "bar",
      x: 0.6, y: 1.3, w: 8.8, h: 4,
      chartColors: ["1F3A5F"],
      showValue: true,
      dataLabelFormatCode: "0.0",
    },
  )

  await deck.appendSlides(pptx, { layout: deck.layouts()[0].name })
}
```

Then render the four slides with `pptx_render` and check them.

## Where to go next

| To | Read |
| --- | --- |
| Understand the model behind these calls | [Core concepts](concepts.md) |
| Style a table, merge cells, or page a long one across slides | [Tables](../tables.md) |
| Clip a picture to a shape | [Images in shapes](../image-in-shape.md) |
| Make text fit its box | [Text that fits](../text-fit.md) |
| Draw lines that stay attached to shapes | [Connectors](../connectors.md) |
| Open an existing deck and edit it | [Read and edit a deck](../reading/read-and-edit.md) |
| Turn a deck into a script | [Deck to script](../reference/pptx-to-script.md) |
| Ship a smaller browser bundle | [Smaller bundles](../bundle-size.md) |
| Look up every option | [API reference](../reference/api/index.md) |
