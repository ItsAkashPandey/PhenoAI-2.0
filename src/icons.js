// Phosphor icons (MIT), regular weight, inlined at build time.
import arrowLeft from '@phosphor-icons/core/regular/arrow-left.svg?raw';
import arrowRight from '@phosphor-icons/core/regular/arrow-right.svg?raw';
import arrowSquareOut from '@phosphor-icons/core/regular/arrow-square-out.svg?raw';
import undo from '@phosphor-icons/core/regular/arrow-counter-clockwise.svg?raw';
import redo from '@phosphor-icons/core/regular/arrow-clockwise.svg?raw';
import check from '@phosphor-icons/core/regular/check.svg?raw';
import x from '@phosphor-icons/core/regular/x.svg?raw';
import plus from '@phosphor-icons/core/regular/plus.svg?raw';
import minus from '@phosphor-icons/core/regular/minus.svg?raw';
import folderOpen from '@phosphor-icons/core/regular/folder-open.svg?raw';
import images from '@phosphor-icons/core/regular/images.svg?raw';
import database from '@phosphor-icons/core/regular/database.svg?raw';
import table from '@phosphor-icons/core/regular/table.svg?raw';
import fileCsv from '@phosphor-icons/core/regular/file-csv.svg?raw';
import fileXls from '@phosphor-icons/core/regular/file-xls.svg?raw';
import download from '@phosphor-icons/core/regular/download-simple.svg?raw';
import upload from '@phosphor-icons/core/regular/upload-simple.svg?raw';
import polygon from '@phosphor-icons/core/regular/polygon.svg?raw';
import rectangle from '@phosphor-icons/core/regular/rectangle.svg?raw';
import cursor from '@phosphor-icons/core/regular/cursor.svg?raw';
import paint from '@phosphor-icons/core/regular/paint-brush.svg?raw';
import eraser from '@phosphor-icons/core/regular/eraser.svg?raw';
import trash from '@phosphor-icons/core/regular/trash.svg?raw';
import eye from '@phosphor-icons/core/regular/eye.svg?raw';
import eyeSlash from '@phosphor-icons/core/regular/eye-slash.svg?raw';
import info from '@phosphor-icons/core/regular/info.svg?raw';
import warning from '@phosphor-icons/core/regular/warning-circle.svg?raw';
import lock from '@phosphor-icons/core/regular/lock-simple.svg?raw';
import sliders from '@phosphor-icons/core/regular/sliders-horizontal.svg?raw';
import leaf from '@phosphor-icons/core/regular/leaf.svg?raw';
import scan from '@phosphor-icons/core/regular/scan.svg?raw';
import target from '@phosphor-icons/core/regular/target.svg?raw';
import crosshair from '@phosphor-icons/core/regular/crosshair-simple.svg?raw';
import mapPin from '@phosphor-icons/core/regular/map-pin.svg?raw';
import globe from '@phosphor-icons/core/regular/globe-hemisphere-west.svg?raw';
import thermometer from '@phosphor-icons/core/regular/thermometer-simple.svg?raw';
import sun from '@phosphor-icons/core/regular/sun.svg?raw';
import rain from '@phosphor-icons/core/regular/cloud-rain.svg?raw';
import drop from '@phosphor-icons/core/regular/drop-half.svg?raw';
import chart from '@phosphor-icons/core/regular/chart-line-up.svg?raw';
import wave from '@phosphor-icons/core/regular/wave-sine.svg?raw';
import broadcast from '@phosphor-icons/core/regular/broadcast.svg?raw';
import chat from '@phosphor-icons/core/regular/chat-circle-text.svg?raw';
import github from '@phosphor-icons/core/regular/github-logo.svg?raw';
import stack from '@phosphor-icons/core/regular/stack.svg?raw';
import squares from '@phosphor-icons/core/regular/squares-four.svg?raw';
import list from '@phosphor-icons/core/regular/list-bullets.svg?raw';
import magnifier from '@phosphor-icons/core/regular/magnifying-glass.svg?raw';
import play from '@phosphor-icons/core/regular/play.svg?raw';
import pause from '@phosphor-icons/core/regular/pause.svg?raw';
import gear from '@phosphor-icons/core/regular/gear-six.svg?raw';
import copy from '@phosphor-icons/core/regular/copy.svg?raw';
import selection from '@phosphor-icons/core/regular/selection-plus.svg?raw';
import mountains from '@phosphor-icons/core/regular/mountains.svg?raw';
import funnel from '@phosphor-icons/core/regular/funnel.svg?raw';
import plant from '@phosphor-icons/core/regular/plant.svg?raw';
import tree from '@phosphor-icons/core/regular/tree.svg?raw';
import wind from '@phosphor-icons/core/regular/wind.svg?raw';
import house from '@phosphor-icons/core/regular/house.svg?raw';

const clean = (svg) => svg.replace('<svg ', '<svg aria-hidden="true" focusable="false" ');

export const I = Object.fromEntries(Object.entries({
  arrowLeft, arrowRight, arrowSquareOut, undo, redo, check, x, plus, minus, folderOpen, images, database, table, fileCsv, fileXls,
  download, upload, polygon, rectangle, cursor, paint, eraser, trash, eye, eyeSlash, info, warning, lock, sliders, leaf, scan,
  target, crosshair, mapPin, globe, thermometer, sun, rain, drop, chart, wave, broadcast, chat, github, stack, squares, list,
  magnifier, play, pause, gear, copy, selection, mountains, funnel, plant, tree, wind, house,
}).map(([k, v]) => [k, clean(v)]));
