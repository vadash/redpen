// @ts-strict

const START = String.raw`\b(?<=(?:^|[.!?\n"“«])[ \t]*)`
const NEXT = String.raw`[.!?][ \t]{1,2}`
const END = String.raw`(?=\.(?!\d)|[!?…\r\n"”»]|$)`

export { END, NEXT, START }
