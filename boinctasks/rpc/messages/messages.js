/*
    BoincTasks Js to show and control one or multiple BOINC clients.
    Copyright (C) 2021-now  eFMer

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see <https://www.gnu.org/licenses/>.
*/

const Functions = require('../functions/functions');
const functions = new Functions();
const Logging = require('../functions/logging');
const logging = new Logging();

// Only use an incremental request after checking the buffer on this socket.
const syncedSockets = new WeakSet();

function sameRun(con, incoming)
{
    // The Messages tab can sort the cached rows in place.
    let bySeqno = new Map(incoming.map(item => [item.seqno, item]));
    if (!bySeqno.has(con.msgSeqnoHigh)) return false;
    return con.messages.msgTable.every(cached => {
        let item = bySeqno.get(cached.seqno);
        return !item || (item.time === cached.time && item.body === cached.body &&
            item.project === cached.project && item.pri === cached.pri);
    });
}

class MessageItems
{
    add(con, messages)
    {
        try 
        {
            this.msg = messages.msg;
            if (!Array.isArray(this.msg) || this.msg.length === 0) return null;
            let len = this.msg.length;
            let incoming = [];
            for (let i=0; i<len; i++)
            {
                let item = this.msg[i];
                let time = parseInt(item.time);
                let seqno = parseInt(item.seqno);
                if (!Number.isInteger(seqno) || seqno < 1 || !Number.isInteger(time)) return null;
                let timeS = functions.getFormattedTime(time);
                let messageItem = new Object();
                messageItem.computer = con.computerName;                
                messageItem.seqno = seqno;
                messageItem.project = item.project.toString();
                messageItem.pri = parseInt(item.pri);
                messageItem.time = time;
                messageItem.timeS = timeS;
                messageItem.body = item.body.toString();

                incoming.push(messageItem);
            }

            this.msgTable = incoming;
            if (con.messages != null && con.msgSeqnoHigh > 0)
            {
                if (syncedSockets.has(con.client_socket))
                {
                    this.msgTable = con.messages.msgTable.concat(incoming);
                }
                else if (sameRun(con, incoming))
                {
                    // Preserve older rows that BOINC has discarded from its buffer.
                    let newer = incoming.filter(item => item.seqno > con.msgSeqnoHigh);
                    this.msgTable = con.messages.msgTable.concat(newer);
                }
            }

            // Check for a gap in the sequence. The displayed table may be sorted.
            let seqArray = this.msgTable.map(item => item.seqno).sort(sortSeqCompare);
            for (let s=1; s<seqArray.length; s++)
            {
                if (seqArray[s] !== seqArray[s-1] + 1) return null;
            }
            con.msgSeqnoHigh = seqArray[seqArray.length-1];
            con.msgSeqnoAdded = con.msgSeqnoHigh;
            return this.msgTable;
        } catch (error) {
            logging.logError('Messages,add', error);             
            return null;
        }        
    }

    getTable()
    {
        return this.messagesTable;
    } 
}
class Messages{
    getMessages(con)
    {
        try 
        {  
            con.client_callbackI = messagesData;
            con.client_completeData = "";
            var messages = con.messages;
            let request = '';
            if (messages == null || con.msgSeqnoHigh < 1 || !syncedSockets.has(con.client_socket))
            {
                request = "<get_messages/>\n";
            }
            else
            {
                let seqno = con.msgSeqnoHigh;
                request = "<get_messages><seqno>" + seqno + "</seqno></get_messages>";           
            }
            functions.sendRequest(con.client_socket, request);            
        } catch (error) {           
            con.mode = 'error';
            con.error = error;            
            logging.logError('Messages,getMessages', error);                   
        }  
    }        
}
module.exports = Messages;

function messagesData()
{
    try 
    {                  
        var messages = parseMessages(this.client_completeData);
        if (messages == null || (messages.msg == null &&
            (typeof messages !== 'string' || messages.trim() !== '')))
        {
            this.mode = 'empty';
            return;
        }
        if (messages.msg != void 0)
        {
            var messageItems = new MessageItems();
            if (messageItems.add(this, messages) == null)
            {
                // Retry a full request, including message 1, after a sequence gap.
                syncedSockets.delete(this.client_socket);
                this.mode = 'empty';
                return;
            }
            this.messages = messageItems;
        }
        else if (!syncedSockets.has(this.client_socket))
        {
            // Only a full reply can tell us that the client buffer is empty.
            this.messages = null;
            this.msgSeqnoHigh = 0;
            this.msgSeqnoAdded = 0;
        }
        syncedSockets.add(this.client_socket);
        this.mode = "OK";
    } catch (error) {
        logging.logError('Messages,messagesData', error);           
        this.mode = 'errorc';
        this.error = error;
    }
} 

function parseMessages(xml)
{
    let messagesReturn = null;
    try {
        let bConvert = true;
        
        // message has illegal xml characters in download link.
        while (bConvert)
        {
            bConvert = false;
            let linkB = xml.indexOf("<a");
            if (linkB >=0)
            {
                let linkE = xml.indexOf("</a>")
                let linkS = xml.substring(linkB, linkE+4);
                linkS = linkS.replace("<a ","[");
                linkS = linkS.replace("</a>", "]");
                linkS = linkS.replace(">", "]");
                bConvert = true;

                let left = xml.substring(0,linkB);
                let right = xml.substring(linkE+4)

                xml = left + linkS + right;
            }
        }
//        xml = xml.replace("\u0003", "");
        let parseString = require('xml2js').parseString;
        parseString(xml, function (err, result) {        
            if (functions.isDefined(result))
            {
                let messagesArray = result['boinc_gui_rpc_reply']['msgs'];
                if (functions.isDefined(messagesArray))
                {
                    messagesReturn = messagesArray[0];
                    return messagesReturn;
                }
            }
            return null;
        });
    } catch (error) {
        logging.logError('Messages,parseMessages', error);              
        return null;
    }
    return messagesReturn
}

function sortSeqCompare(a,b)
{
    try {
            if (a > b) return 1;
            if (a < b) return -1;
            return 0;
    } catch (error) {
        logging.logError('Messages,sortSeqCompare', error); 
    }
}