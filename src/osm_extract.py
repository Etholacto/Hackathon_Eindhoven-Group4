"""Cut a bounding box out of a large OpenStreetMap .osm.pbf into a small, complete one.

A regional extract (e.g. Geofabrik's socal, ~670 MB) is too heavy to read for every build.
This reads it once and keeps:
  - every node inside the box,
  - every way with at least one node inside the box (whole way, all its nodes),
  - every relation with a member kept above (so multipolygons such as forests and parks
    that reach into the box stay complete),
then adds everything those objects refer to, so the result is referentially complete.

Usage (from the repo root):
  python src/osm_extract.py <big.osm.pbf> <out.osm.pbf> min_lon min_lat max_lon max_lat
"""
import argparse
import pathlib
import time

import osmium


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("bbox", nargs=4, type=float, metavar="min_lon min_lat max_lon max_lat")
    a = ap.parse_args()
    W, S, E, N = a.bbox
    t0 = time.time()

    # pass 1: ids of the nodes inside the box, then of the ways and relations using them
    nodes, ways, rels = osmium.IdTracker(), osmium.IdTracker(), osmium.IdTracker()
    for o in osmium.FileProcessor(a.src, osmium.osm.NODE):
        loc = o.location
        if loc.valid() and W <= loc.lon <= E and S <= loc.lat <= N:
            nodes.add_node(o.id)
    print(f"nodes in box: {len(nodes.node_ids()):,} ({time.time() - t0:.0f} s)")
    for o in osmium.FileProcessor(a.src, osmium.osm.WAY | osmium.osm.RELATION):
        if o.is_way():
            if any(n.ref in nodes.node_ids() for n in o.nodes):
                ways.add_way(o.id)
        elif any((m.type == "w" and m.ref in ways.way_ids()) or
                 (m.type == "n" and m.ref in nodes.node_ids()) for m in o.members):
            rels.add_relation(o.id)
    print(f"ways: {len(ways.way_ids()):,}, relations: {len(rels.relation_ids()):,} "
          f"({time.time() - t0:.0f} s)")

    # pass 2: write them, with every object they refer to
    pathlib.Path(a.out).parent.mkdir(parents=True, exist_ok=True)
    with osmium.BackReferenceWriter(a.out, ref_src=a.src, overwrite=True) as w:
        for o in osmium.FileProcessor(a.src):
            if ((o.is_node() and o.id in nodes.node_ids()) or (o.is_way() and o.id in ways.way_ids())
                    or (o.is_relation() and o.id in rels.relation_ids())):
                w.add(o)
    print(f"wrote {a.out} ({pathlib.Path(a.out).stat().st_size / 1e6:.1f} MB, "
          f"{time.time() - t0:.0f} s)")


if __name__ == "__main__":
    main()
